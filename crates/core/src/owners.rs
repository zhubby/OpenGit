// [INPUT]: 目标分支 CODEOWNERS、共同祖先到源分支的变更和有效审批人
// [OUTPUT]: 汇总命中规则、有效审批及缺失审批的模式
// [POS]: 仅从目标分支读规则，防止待合并修改自我授权
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{
    policy,
    store::{Ctx, Eligibility, R, Repository, name},
};
use git2::{ErrorCode, Repository as Bare, Tree};
use std::{collections::HashSet, path::Path};

struct Entry<'a> {
    pattern: &'a str,
    owners: Vec<String>,
}

fn parse<'a>(owner: &str, text: &'a str) -> Option<Vec<Entry<'a>>> {
    let mut entries = Vec::new();
    for line in text.lines() {
        let mut fields = line
            .split_ascii_whitespace()
            .take_while(|s| !s.starts_with('#'));
        let Some(pattern) = fields.next() else {
            continue;
        };
        if pattern.trim_matches('/').is_empty()
            || pattern.len() > 512
            || pattern.contains(['!', '?', '[', ']', '\\'])
        {
            return None;
        }
        let mut owners = Vec::new();
        for s in fields {
            let account = s.strip_prefix('@')?;
            owners.push(if let Some((org, team)) = account.split_once('/') {
                if !org.eq_ignore_ascii_case(owner) {
                    return None;
                }
                format!("team/{}", name(team).ok()?)
            } else {
                name(account).ok()?
            });
        }
        if owners.is_empty() {
            return None;
        }
        entries.push(Entry { pattern, owners });
    }
    (!entries.is_empty()).then_some(entries)
}

fn matches(pattern: &str, path: &str) -> bool {
    if !pattern.contains('/') {
        return path
            .split('/')
            .any(|component| policy::matches_pattern(pattern, component));
    }
    let pattern = pattern.strip_prefix('/').unwrap_or(pattern);
    if pattern.ends_with('/') {
        return path
            .match_indices('/')
            .any(|(n, _)| policy::matches_pattern(pattern, &path[..=n]));
    }
    policy::matches_pattern(pattern, path)
}

fn load(repo: &Bare, base: &Tree<'_>) -> R<Option<git2::Oid>> {
    for file in [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"] {
        match base.get_path(Path::new(file)) {
            Ok(entry) => {
                if !matches!(entry.filemode(), 0o100644 | 0o100755)
                    || repo.odb()?.read_header(entry.id())?.0 > 1024 * 1024
                {
                    return Ok(None);
                }
                return Ok(Some(entry.id()));
            }
            Err(e) if e.code() == ErrorCode::NotFound => (),
            Err(e) => return Err(e.into()),
        }
    }
    Ok(None)
}

pub(crate) fn assess(
    c: &Ctx,
    r: &Repository,
    repo: &Bare,
    out: &mut Eligibility,
    approved: &HashSet<String>,
) -> R<()> {
    out.invalid_codeowners = true;
    let base = repo.find_commit(out.base.parse()?)?;
    let Some(id) = load(repo, &base.tree()?)? else {
        return Ok(());
    };
    let file = repo.find_blob(id)?;
    let Some(entries) = std::str::from_utf8(file.content())
        .ok()
        .and_then(|text| parse(&r.owner, text))
    else {
        return Ok(());
    };
    let head = repo.find_commit(out.head.parse()?)?;
    let ancestor = repo.find_commit(repo.merge_base(base.id(), head.id())?)?;
    let diff = repo.diff_tree_to_tree(Some(&ancestor.tree()?), Some(&head.tree()?), None)?;
    let mut checked = HashSet::new();
    // 未执行重命名检测。一次移动表现为删除旧路径并添加新路径。
    for delta in diff.deltas() {
        let file = delta.new_file();
        let Some(path) = file.path().and_then(Path::to_str) else {
            return Ok(());
        };
        let Some((index, entry)) = entries
            .iter()
            .enumerate()
            .rev()
            .find(|(_, entry)| matches(entry.pattern, path))
        else {
            continue;
        };
        if !checked.insert(index) {
            continue;
        }
        let mut ok = false;
        for user in approved {
            if policy::includes(c, r, &entry.owners, user)? {
                ok = true;
                break;
            }
        }
        out.owner_rules += 1;
        if ok {
            out.approved_owner_rules += 1;
        } else if out.pending_owner_patterns.len() < 32 {
            out.pending_owner_patterns.push(entry.pattern.to_owned());
        }
    }
    out.invalid_codeowners = false;
    Ok(())
}
