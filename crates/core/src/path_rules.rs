// [INPUT]: 当前仓库、路径规则、用户和团队继承关系
// [OUTPUT]: 路径级读写授权、规则管理、基于事务内适用规则的提交历史与差异路径复核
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

fn allow_descendant(c: &Ctx, repo: &Repository, path: &str, action: &str) -> R<bool> {
    let prefix = format!("{path}/");
    Ok(all_applicable(c, repo, action)?
        .iter()
        .any(|rule| rule.effect == "allow" && can_consume_prefix(&rule.pattern, &prefix)))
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

fn rules_for(c: &Ctx, repo: &Repository, path: &str, action: &str) -> R<Vec<PathRule>> {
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
    let mut out = Vec::new();
    for rule in rows {
        if path_matches(&rule.pattern, path) && subject_matches(c, repo, &rule.subject)? {
            out.push(rule);
        }
    }
    Ok(out)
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

fn check_scope(c: &Ctx, repo: &Repository, path: &str, action: &str) -> R<()> {
    if path.is_empty() {
        return check(c, repo, path, action);
    }
    // A directory entry can be a scope marker for descendants. Keep an exact
    // deny effective on that directory instead of probing a synthetic child
    // and accidentally bypassing the explicit rejection.
    let direct = rules_for(c, repo, path, action)?;
    if direct.iter().any(|rule| rule.effect == "deny") {
        return Err(denied());
    }
    if direct.iter().any(|rule| rule.effect == "allow") {
        return Ok(());
    }
    match check(c, repo, path, action) {
        Ok(()) => Ok(()),
        Err(_) if allow_descendant(c, repo, path, action)? => Ok(()),
        Err(_) => check(c, repo, &format!("{path}/__opengit_scope__"), action),
    }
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
    check_revision_with_rules(&all_applicable(c, repo, action)?, bare, old, new)
}

pub(crate) fn check_revision_with_rules(
    rules: &[PathRule],
    bare: &Bare,
    old: &str,
    new: &str,
) -> R<()> {
    let old_id = Oid::from_str(old)?;
    let new_id = Oid::from_str(new)?;
    let commit_id = |id: Oid| -> R<Oid> { Ok(bare.find_object(id, None)?.peel_to_commit()?.id()) };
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
        let commit = bare.find_commit(id?)?;
        if commit.parent_count() == 0 {
            check_tree_diff(rules, bare, None, Some(&commit.tree()?))?;
        } else {
            for parent in commit.parents() {
                check_tree_diff(rules, bare, Some(&parent.tree()?), Some(&commit.tree()?))?;
            }
        }
    }
    Ok(())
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

pub(crate) fn filter_tree(c: &Ctx, repo: &Repository, prefix: &str, data: Vec<u8>) -> R<Vec<u8>> {
    if !has_rules(c, repo, "read")? {
        return Ok(data);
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
        if check_scope(c, repo, &path, "read").is_ok() {
            out.extend_from_slice(line);
        }
    }
    Ok(out)
}

/// Filter path-bearing code responses before they leave the service. `log`
/// contains only the requested path, `search` prefixes each result with an
/// object id and path, and `diff` is emitted in per-file sections.
pub(crate) fn filter_code_output(
    c: &Ctx,
    repo: &Repository,
    _prefix: &str,
    action: &str,
    data: Vec<u8>,
) -> R<Vec<u8>> {
    if !has_rules(c, repo, "read")? {
        return Ok(data);
    }
    if action == "log" {
        // A log line contains commit metadata without the changed paths. Once
        // path rules exist, returning it would disclose commits that touched a
        // denied sibling. Exact file logs remain safe because the query itself
        // is path scoped, while aggregate and directory logs fail closed.
        ensure!(
            !has_rules(c, repo, "read")?,
            blocked("log is unavailable while path rules are active")
        );
        return Ok(data);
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
                    && check(c, repo, path, "read").is_ok()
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
                && check(c, repo, left, "read").is_ok()
                && check(c, repo, right, "read").is_ok();
        }
        if action != "diff" || allowed_diff {
            out.extend_from_slice(line);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::{PathRule, can_consume_prefix, check_revision_with_rules, matches, path_matches};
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
        check_revision_with_rules(&[], &repo, ZERO, &tip)?;
        assert!(check_revision_with_rules(&rules, &repo, ZERO, &tip).is_err());
        assert!(check_revision_with_rules(&rules, &repo, &first, &tip).is_err());
        assert!(check_revision_with_rules(&rules, &repo, &first, ZERO).is_err());
        check_revision_with_rules(&rules, &repo, &tip, ZERO)?;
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
