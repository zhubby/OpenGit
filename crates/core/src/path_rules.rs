// [INPUT]: 当前仓库、路径规则、用户和团队继承关系
// [OUTPUT]: 路径级读写授权、规则管理、目录、搜索和差异按请求共用适用规则的逐路径复核，同批引用复用已检查的提交差异
// [POS]: 代码 API、Git 传输和合并流程共享的细粒度权限边界
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::*;
use git2::{DiffOptions, Oid, Repository as Bare};

fn valid_pattern(pattern: &str) -> bool {
    !pattern.is_empty()
        && pattern.len() <= 4096
        && !pattern.contains(['\0', '\n', '\r', '\t'])
        && pattern
            .split('/')
            .all(|part| !matches!(part, "" | "." | ".." | ".git"))
}

fn matches(pattern: &str, path: &str) -> bool {
    let pat = pattern.as_bytes();
    let text = path.as_bytes();
    let (mut p, mut i, mut start, mut star) = (0, 0, 0, None);
    while i < text.len() {
        if pat.get(p) == Some(&b'*') {
            p += 1;
            star = Some(p);
            start = i;
        } else if pat.get(p) == Some(&text[i]) {
            p += 1;
            i += 1;
        } else if let Some(next) = star {
            start += 1;
            i = start;
            p = next;
        } else {
            return false;
        }
    }
    pat[p..].iter().all(|b| *b == b'*')
}

// Returns whether the glob can consume the supplied prefix. This is used for
// directory entries, where a rule such as `src/*/private` must also authorize
// the `src/team/private` directory before its children are visited.
fn can_consume_prefix(pattern: &str, prefix: &str) -> bool {
    let prefix = prefix.trim_end_matches('/');
    if path_matches(pattern, prefix) {
        return true;
    }
    let pat = pattern.as_bytes();
    let mut states = vec![false; pat.len() + 1];
    states[0] = true;
    for p in 0..pat.len() {
        if pat[p] == b'*' && states[p] {
            states[p + 1] = true;
        }
    }
    for byte in prefix.bytes() {
        let mut next = vec![false; pat.len() + 1];
        for p in 0..pat.len() {
            if !states[p] {
                continue;
            }
            if pat[p] == b'*' {
                next[p] = true;
            } else if pat[p] == byte {
                next[p + 1] = true;
            }
        }
        for p in 0..pat.len() {
            if pat[p] == b'*' && next[p] {
                next[p + 1] = true;
            }
        }
        states = next;
    }
    states.into_iter().any(|state| state)
}

fn path_matches(pattern: &str, path: &str) -> bool {
    if matches(pattern, path) {
        return true;
    }
    path.match_indices('/')
        .map(|(index, _)| &path[..index])
        .any(|ancestor| matches(pattern, ancestor))
}

fn subject_matches(c: &Ctx, repo: &Repository, subject: &str) -> R<bool> {
    if subject.is_empty() || subject == "*" || subject == c.user {
        return Ok(true);
    }
    if let Some(team) = subject.strip_prefix("team/") {
        return crate::teams::includes(c, &repo.owner, &c.user, team);
    }
    Ok(false)
}

pub(crate) fn all_applicable(c: &Ctx, repo: &Repository, action: &str) -> R<Vec<PathRule>> {
    let rows = list(
        c.db,
        "SELECT repo,pattern,subject,action,effect,priority,0 FROM path_rules WHERE repo=? AND action=? ORDER BY priority DESC,pattern,subject",
        params![repo.id, action],
        |row| {
            Ok(PathRule {
                repo: row.get(0)?,
                pattern: row.get(1)?,
                subject: row.get(2)?,
                action: row.get(3)?,
                effect: row.get(4)?,
                priority: row.get(5)?,
                remove: false,
            })
        },
    )?;
    let mut applicable = Vec::new();
    for rule in rows {
        if subject_matches(c, repo, &rule.subject)? {
            applicable.push(rule);
        }
    }
    Ok(applicable)
}

/// Check one path. Explicit deny wins over every allow. A matching allow is
/// required whenever the caller has a path rule for that action.
pub(crate) fn check(c: &Ctx, repo: &Repository, path: &str, action: &str) -> R<()> {
    check_applicable(&all_applicable(c, repo, action)?, path)
}

pub(crate) fn check_applicable(applicable: &[PathRule], path: &str) -> R<()> {
    ensure!(
        path.len() <= 4096
            && !path.contains(['\0', '\n', '\r', '\t'])
            && (path.is_empty()
                || path
                    .split('/')
                    .all(|p| !matches!(p, "" | "." | ".." | ".git"))),
        bad("path")
    );
    let mut allowed = !applicable.iter().any(|rule| rule.effect == "allow");
    for rule in applicable
        .iter()
        .filter(|rule| path_matches(&rule.pattern, path))
    {
        ensure!(rule.effect == "allow", denied());
        allowed = true;
    }
    ensure!(allowed, denied());
    Ok(())
}

// 目录项可代表受权的后代，但显式拒绝目录本身时不能探测其子路径。
fn check_scope(rules: &[PathRule], path: &str) -> R<()> {
    if path.is_empty() {
        return check_applicable(rules, path);
    }
    let mut allowed = false;
    for rule in rules
        .iter()
        .filter(|rule| path_matches(&rule.pattern, path))
    {
        ensure!(rule.effect != "deny", denied());
        allowed |= rule.effect == "allow";
    }
    if allowed || check_applicable(rules, path).is_ok() {
        return Ok(());
    }
    if rules
        .iter()
        .any(|rule| rule.effect == "allow" && can_consume_prefix(&rule.pattern, path))
    {
        return Ok(());
    }
    check_applicable(rules, &format!("{path}/__opengit_scope__"))
}

pub(crate) fn has_rules(c: &Ctx, repo: &Repository, action: &str) -> R<bool> {
    Ok(!all_applicable(c, repo, action)?.is_empty())
}

pub(crate) fn guard_scope(c: &Ctx, repo: &Repository, path: &str, action: &str) -> R<()> {
    if path.is_empty() && !all_applicable(c, repo, action)?.is_empty() {
        return Err(blocked("path-restricted access requires a path"));
    }
    Ok(())
}

pub(crate) fn set_path_rule(c: &Ctx, mut x: PathRule) -> R<PathRule> {
    let repo = c.repo(&x.repo, 5)?;
    c.writable(&repo.id)?;
    x.repo = repo.id;
    x.pattern = x.pattern.trim_matches('/').to_owned();
    if x.subject.is_empty() {
        x.subject = "*".into();
    }
    if let Some(team) = x.subject.strip_prefix("team/") {
        x.subject = format!("team/{}", name(team)?);
    } else if x.subject != "*" {
        x.subject = name(&x.subject)?;
    }
    ensure!(valid_pattern(&x.pattern), bad("invalid path pattern"));
    ensure!(
        matches!(x.action.as_str(), "read" | "write"),
        bad("invalid path action")
    );
    ensure!(
        matches!(x.effect.as_str(), "allow" | "deny"),
        bad("invalid path effect")
    );
    ensure!(
        (-1000..=1000).contains(&x.priority),
        bad("invalid path priority")
    );
    if x.remove {
        c.db.execute("DELETE FROM path_rules WHERE repo=? AND pattern=? AND subject=? AND action=? AND effect=?", params![x.repo,x.pattern,x.subject,x.action,x.effect])?;
    } else {
        c.db.execute("INSERT INTO path_rules(repo,pattern,subject,action,effect,priority) VALUES(?,?,?,?,?,?) ON CONFLICT(repo,pattern,subject,action,effect) DO UPDATE SET priority=excluded.priority", params![x.repo,x.pattern,x.subject,x.action,x.effect,x.priority])?;
    }
    c.event(&x.repo, "path_rule.changed", &encode(&x)?, 0)?;
    Ok(x)
}

pub(crate) fn list_path_rules(c: &Ctx, x: Repo) -> R<PathRules> {
    let repo = c.repo(&x.repo, 1)?;
    Ok(PathRules {
        rules: list(
            c.db,
            "SELECT repo,pattern,subject,action,effect,priority FROM path_rules WHERE repo=? ORDER BY priority DESC,pattern,subject",
            [&repo.id],
            |row| {
                Ok(PathRule {
                    repo: row.get(0)?,
                    pattern: row.get(1)?,
                    subject: row.get(2)?,
                    action: row.get(3)?,
                    effect: row.get(4)?,
                    priority: row.get(5)?,
                    remove: false,
                })
            },
        )?,
    })
}

pub(crate) fn check_revision(
    c: &Ctx,
    repo: &Repository,
    bare: &Bare,
    old: &str,
    new: &str,
    action: &str,
) -> R<()> {
    RevisionChecks::new(&all_applicable(c, repo, action)?, bare, false).check(old, new)
}

// 仅在同一对象库、同一次授权的引用批次内复用检查。缓存满后继续正常校验。
pub(crate) struct RevisionChecks<'a> {
    rules: &'a [PathRule],
    bare: &'a Bare,
    checked: Option<std::collections::HashSet<Oid>>,
}

impl<'a> RevisionChecks<'a> {
    pub(crate) fn new(rules: &'a [PathRule], bare: &'a Bare, multiple_refs: bool) -> Self {
        Self {
            rules,
            bare,
            checked: multiple_refs.then(Default::default),
        }
    }

    pub(crate) fn check(&mut self, old: &str, new: &str) -> R<()> {
        let (rules, bare) = (self.rules, self.bare);
        let old_id = Oid::from_str(old)?;
        let new_id = Oid::from_str(new)?;
        let commit_id =
            |id: Oid| -> R<Oid> { Ok(bare.find_object(id, None)?.peel_to_commit()?.id()) };
        if new_id.is_zero() {
            if old_id.is_zero() {
                return Ok(());
            }
            let old_tree = bare.find_commit(commit_id(old_id)?)?.tree()?;
            check_tree_diff(rules, bare, Some(&old_tree), None)?;
            return Ok(());
        }
        let new_id = commit_id(new_id)?;
        let old_id = (!old_id.is_zero()).then(|| commit_id(old_id)).transpose()?;
        let mut walk = bare.revwalk()?;
        walk.push(new_id)?;
        if let Some(old_id) = old_id {
            walk.hide(old_id)?;
        }
        let mut commits = 0usize;
        for id in walk {
            commits += 1;
            ensure!(commits <= 100_000, full());
            // 每个引用仍独立遍历并计数。命中只免去当前提交的所有父差异检查。
            let id = id?;
            if self.checked.as_ref().is_some_and(|seen| seen.contains(&id)) {
                continue;
            }
            let commit = bare.find_commit(id)?;
            if commit.parent_count() == 0 {
                check_tree_diff(rules, bare, None, Some(&commit.tree()?))?;
            } else {
                for parent in commit.parents() {
                    check_tree_diff(rules, bare, Some(&parent.tree()?), Some(&commit.tree()?))?;
                }
            }
            if let Some(seen) = &mut self.checked
                && seen.len() < 100_000
            {
                seen.insert(id);
            }
        }
        Ok(())
    }
}

fn check_tree_diff(
    rules: &[PathRule],
    bare: &Bare,
    old: Option<&git2::Tree<'_>>,
    new: Option<&git2::Tree<'_>>,
) -> R<()> {
    let mut options = DiffOptions::new();
    options.include_untracked(false);
    let diff = bare.diff_tree_to_tree(old, new, Some(&mut options))?;
    for delta in diff.deltas() {
        // Renames and copies have two path identities. Check both sides so a
        // write cannot move a protected file through an unrestricted name.
        for path in [delta.old_file().path(), delta.new_file().path()]
            .into_iter()
            .flatten()
        {
            check_applicable(rules, &path.to_string_lossy())?;
        }
    }
    Ok(())
}

pub(crate) fn filter_tree(rules: &[PathRule], prefix: &str, data: Vec<u8>) -> Vec<u8> {
    if rules.is_empty() {
        return data;
    }
    let mut out = Vec::with_capacity(data.len());
    for line in data.split_inclusive(|b| *b == b'\n') {
        let text = String::from_utf8_lossy(line);
        let name = text
            .trim_end_matches(['\r', '\n'])
            .split_once('\t')
            .map(|(_, name)| name)
            .unwrap_or("");
        if name.is_empty() || name.contains(['\0', '\n', '\r', '\t']) {
            continue;
        }
        let path = if prefix.is_empty() {
            name.to_owned()
        } else {
            format!("{prefix}/{name}")
        };
        if check_scope(rules, &path).is_ok() {
            out.extend_from_slice(line);
        }
    }
    out
}

// search 逐行核对文件路径，diff 每节都同时检查旧路径和新路径。
pub(crate) fn filter_code_output(rules: &[PathRule], action: &str, data: Vec<u8>) -> Vec<u8> {
    if rules.is_empty() {
        return data;
    }
    let mut out = Vec::with_capacity(data.len());
    let mut allowed_diff = false;
    for line in data.split_inclusive(|b| *b == b'\n') {
        let text = String::from_utf8_lossy(line);
        if action == "search" {
            let Some(rest) = text.get(41..) else { continue };
            // Search output is `oid:path:line:text`. A path may contain a
            // colon, so accept only a candidate whose next field is numeric.
            let mut allowed = false;
            for (index, _) in rest.match_indices(':') {
                let path = &rest[..index];
                let Some(after_path) = rest.get(index + 1..) else {
                    continue;
                };
                let Some((line_number, _)) = after_path.split_once(':') else {
                    continue;
                };
                if !line_number.is_empty()
                    && line_number.bytes().all(|byte| byte.is_ascii_digit())
                    && check_applicable(rules, path).is_ok()
                {
                    allowed = true;
                    break;
                }
            }
            if allowed {
                out.extend_from_slice(line);
            }
            continue;
        }
        if action == "diff" && text.starts_with("diff --git ") {
            let mut fields = text.trim_end_matches(['\r', '\n']).split_whitespace();
            let _ = fields.next();
            let _ = fields.next();
            let left = fields.next().unwrap_or("").strip_prefix("a/").unwrap_or("");
            let right = fields.next().unwrap_or("").strip_prefix("b/").unwrap_or("");
            allowed_diff = !left.is_empty()
                && !right.is_empty()
                && check_applicable(rules, left).is_ok()
                && check_applicable(rules, right).is_ok();
        }
        if action != "diff" || allowed_diff {
            out.extend_from_slice(line);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{PathRule, RevisionChecks, can_consume_prefix, matches, path_matches};
    use crate::git::ZERO;

    #[test]
    fn revision_checks_intermediate_paths_and_deletions() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        let repo = git2::Repository::init_bare(dir.path())?;
        let sig = git2::Signature::now("Test", "test@example.invalid")?;
        let mut builder = repo.treebuilder(None)?;
        builder.insert("private", repo.blob(b"sample")?, 0o100644)?;
        let first = repo.commit(
            None,
            &sig,
            &sig,
            "add",
            &repo.find_tree(builder.write()?)?,
            &[],
        )?;
        builder.remove("private")?;
        builder.insert("public", repo.blob(b"sample")?, 0o100644)?;
        let tip = repo.commit(
            None,
            &sig,
            &sig,
            "rename",
            &repo.find_tree(builder.write()?)?,
            &[&repo.find_commit(first)?],
        )?;
        let rules = [PathRule {
            pattern: "private".into(),
            effect: "deny".into(),
            ..Default::default()
        }];
        let first = first.to_string();
        let tip = tip.to_string();
        let mut batch = RevisionChecks::new(&[], &repo, true);
        batch.check(ZERO, &first)?;
        batch.check(ZERO, &tip)?;
        assert_eq!(batch.checked.as_ref().unwrap().len(), 2);
        // 规则变更不能沿用上批授权。复核失败不得留下成功标记。
        let mut restricted = RevisionChecks::new(&rules, &repo, true);
        assert!(restricted.check(ZERO, &tip).is_err());
        assert!(restricted.check(&first, &tip).is_err());
        assert!(restricted.checked.as_ref().unwrap().is_empty());
        assert!(restricted.check(&first, ZERO).is_err());
        restricted.check(&tip, ZERO)?;
        // 共享历史检查通过，也不能漏掉新分支上的受限路径。
        let deny_public = [PathRule {
            pattern: "public".into(),
            effect: "deny".into(),
            ..Default::default()
        }];
        let mut shared = RevisionChecks::new(&deny_public, &repo, true);
        shared.check(ZERO, &first)?;
        assert!(shared.check(ZERO, &tip).is_err());
        assert_eq!(shared.checked.as_ref().unwrap().len(), 1);
        Ok(())
    }

    #[test]
    fn glob_rules_cover_nested_directory_entries() {
        assert!(matches("src/*/private", "src/team/private"));
        assert!(path_matches("src/*/private", "src/team/private/keys.txt"));
        assert!(can_consume_prefix("src/*/private", "src/team/private/"));
        assert!(!path_matches("src/private", "src/private.bak"));
        assert!(!can_consume_prefix("src/*/private", "docs/team/"));
    }
}
