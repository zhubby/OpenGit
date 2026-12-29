// [INPUT]: 授权后的磁盘目录、完整引用名和对象 ID
// [OUTPUT]: 裸仓库初始化、保留文件模式的提交、合并、引用操作和带作者回调的代码查询
// [POS]: git2 只生成对象，业务层先写意图日志再更新引用
// [PROTOCOL]: Update this header on change, then check AGENTS.md

mod atomic;
mod read;
use anyhow::{Result, ensure};
use git2::{ErrorCode, ObjectType, Oid, Repository, RepositoryInitOptions, Signature, Tree};
pub use read::{Query, archive, query, query_with_authors, templates};
use std::{collections::BTreeSet, path::Path};

pub fn init(dir: &Path, branch: &str, readme: Option<&str>) -> Result<()> {
    let mut opts = RepositoryInitOptions::new();
    opts.bare(true)
        .external_template(false)
        .initial_head(&format!("refs/heads/{branch}"));
    let repo = Repository::init_opts(dir, &opts)?;
    if let Some(name) = readme {
        let mut tree = repo.treebuilder(None)?;
        tree.insert(
            "README.md",
            repo.blob(format!("# {name}\n").as_bytes())?,
            0o100644,
        )?;
        let sig = service()?;
        repo.commit(
            Some("HEAD"),
            &sig,
            &sig,
            "Initialize",
            &repo.find_tree(tree.write()?)?,
            &[],
        )?;
    }
    Ok(())
}
fn service() -> Result<Signature<'static>> {
    Ok(Signature::now("OpenGit", "git@opengit.invalid")?)
}
pub fn current(repo: &Repository, name: &str) -> Result<Oid> {
    match repo.find_reference(name) {
        Ok(r) => r.target().ok_or_else(|| anyhow::anyhow!("indirect ref")),
        Err(e) if e.code() == ErrorCode::NotFound => Ok(Oid::ZERO_SHA1),
        Err(e) => Err(e.into()),
    }
}
pub fn apply(
    repo: &Repository,
    changes: &[(&str, Oid, Oid)],
    verify: Option<(&str, Oid)>,
    prepare: impl FnOnce() -> Result<()>,
) -> Result<()> {
    let mut tx = repo.transaction()?;
    let mut locks = BTreeSet::new();
    for (key, _, _) in changes {
        ensure!(locks.insert(*key), "duplicate ref")
    }
    if let Some((key, _)) = verify {
        ensure!(locks.insert(key), "duplicate verification")
    }
    for key in locks {
        tx.lock_ref(key)?;
    }
    if let Some((key, id)) = verify {
        ensure!(current(repo, key)? == id, "stale verification")
    }
    if changes.len() > 1 {
        for &(name, old, _) in changes {
            ensure!(current(repo, name)? == old, "stale ref");
        }
        return atomic::replace(repo, changes, prepare);
    }
    let sig = service()?;
    for &(key, old, new) in changes {
        ensure!(current(repo, key)? == old, "stale ref");
        if new.is_zero() {
            tx.remove(key)?;
        } else {
            tx.set_target(key, new, Some(&sig), "OpenGit")?;
        }
    }
    // 只有在全部引用成功加锁并核对旧值后，才写入持久化意图。
    prepare()?;
    tx.commit()?;
    Ok(())
}
pub fn resolve(dir: &Path, rev: &str) -> Result<String> {
    let repo = Repository::open_bare(dir)?;
    if rev.len() == 40 && rev.bytes().all(|b| b.is_ascii_hexdigit()) {
        let id = Oid::from_str(rev)?;
        for (key, tip) in opengit_git_storage::refs(&repo, true)? {
            if !(key.starts_with("refs/heads/")
                || key.starts_with("refs/tags/")
                || opengit_git_storage::review_ref(&key))
            {
                continue;
            }
            if let Ok(commit) = repo.find_object(tip, None)?.peel_to_commit()
                && (commit.id() == id || repo.graph_descendant_of(commit.id(), id)?)
            {
                return Ok(id.to_string());
            }
        }
        anyhow::bail!("unreachable commit")
    }
    let target = if rev.is_empty() || rev == "HEAD" {
        repo.head()?
    } else if rev.starts_with("refs/") {
        ensure!(
            rev.starts_with("refs/heads/") || rev.starts_with("refs/tags/"),
            "private ref"
        );
        repo.find_reference(rev)?
    } else {
        match repo.find_reference(&format!("refs/heads/{rev}")) {
            Err(e) if e.code() == ErrorCode::NotFound => {
                repo.find_reference(&format!("refs/tags/{rev}"))?
            }
            other => other?,
        }
    };
    Ok(target.peel_to_commit()?.id().to_string())
}
pub fn has_changes(dir: &Path, base: &str, head: &str) -> Result<bool> {
    Ok(base != head
        && !Repository::open_bare(dir)?
            .graph_descendant_of(Oid::from_str(base)?, Oid::from_str(head)?)?)
}
pub fn pin(dir: &Path, number: i64, head: &str) -> Result<()> {
    Repository::open_bare(dir)?.reference(
        &format!("refs/opengit/mr/{number}/{head}"),
        Oid::from_str(head)?,
        true,
        "review",
    )?;
    Ok(())
}
pub fn merge(dir: &Path, base: &str, head: &str, commit: Option<(&str, bool)>) -> Result<String> {
    let repo = Repository::open_bare(dir)?;
    let base = repo.find_commit(Oid::from_str(base)?)?;
    let head = repo.find_commit(Oid::from_str(head)?)?;
    let mut idx = repo.merge_commits(&base, &head, None)?;
    ensure!(!idx.has_conflicts(), "conflict");
    let Some((title, squash)) = commit else {
        return Ok(String::new());
    };
    let tree = repo.find_tree(idx.write_tree_to(&repo)?)?;
    let sig = service()?;
    let mut parents = vec![&base];
    if !squash {
        parents.push(&head);
    }
    Ok(repo
        .commit(None, &sig, &sig, title, &tree, &parents)?
        .to_string())
}
fn edit(repo: &Repository, tree: Option<&Tree>, path: &str, object: Option<Oid>) -> Result<Oid> {
    let mut builder = repo.treebuilder(tree)?;
    if let Some((name, tail)) = path.split_once('/') {
        let entry = tree.and_then(|tree| tree.get_name(name));
        let child = entry.map(|e| repo.find_tree(e.id())).transpose()?;
        let id = edit(repo, child.as_ref(), tail, object)?;
        if repo.find_tree(id)?.is_empty() {
            builder.remove(name)?;
        } else {
            builder.insert(name, id, 0o040000)?;
        }
    } else {
        let existing = tree.and_then(|t| t.get_name(path));
        ensure!(
            existing
                .as_ref()
                .is_none_or(|e| e.kind() == Some(ObjectType::Blob)),
            "not a file"
        );
        if let Some(oid) = object {
            let mode = existing.map_or(0o100644, |e| e.filemode());
            builder.insert(path, oid, mode)?;
        } else {
            builder.remove(path)?;
        }
    }
    Ok(builder.write()?)
}
pub fn commit_file(
    dir: &Path,
    old: Option<&str>,
    path: &str,
    content: Option<&[u8]>,
    message: &str,
    user: &str,
) -> Result<String> {
    commit_files(dir, old, [(path, content)], message, user)
}
pub fn commit_files<'a>(
    dir: &Path,
    old: Option<&str>,
    changes: impl IntoIterator<Item = (&'a str, Option<&'a [u8]>)>,
    message: &str,
    user: &str,
) -> Result<String> {
    let repo = Repository::open_bare(dir)?;
    let parent = old
        .map(|s| repo.find_commit(Oid::from_str(s)?))
        .transpose()?;
    let mut base = parent.as_ref().map(|c| c.tree()).transpose()?;
    for (path, content) in changes {
        let blob = content.map(|data| repo.blob(data)).transpose()?;
        base = Some(repo.find_tree(edit(&repo, base.as_ref(), path, blob)?)?);
    }
    let tree = base.ok_or_else(|| anyhow::anyhow!("empty batch"))?;
    let author = Signature::now(user, &format!("{user}@opengit.invalid"))?;
    Ok(repo
        .commit(
            None,
            &author,
            &service()?,
            message,
            &tree,
            &parent.iter().collect::<Vec<_>>(),
        )?
        .to_string())
}

fn replay(repo: &Repository, onto: Oid, source: Oid, revert: bool, mainline: u32) -> Result<Oid> {
    let ours = repo.find_commit(onto)?;
    let other = repo.find_commit(source)?;
    ensure!(
        if other.parent_count() > 1 {
            (1..=other.parent_count()).contains(&(mainline as usize))
        } else {
            mainline == 0
        },
        "mainline"
    );
    let mut index = if revert {
        repo.revert_commit(&other, &ours, mainline, None)?
    } else {
        repo.cherrypick_commit(&other, &ours, mainline, None)?
    };
    ensure!(!index.has_conflicts(), "conflict");
    let tree = repo.find_tree(index.write_tree_to(repo)?)?;
    ensure!(tree.id() != ours.tree_id(), "empty change");
    let sig = service()?;
    let author = if revert { service()? } else { other.author() };
    let msg = if revert {
        format!("Revert {source}")
    } else {
        other.message()?.into()
    };
    Ok(repo.commit(None, &author, &sig, &msg, &tree, &[&ours])?)
}

pub fn apply_commit(
    dir: &Path,
    onto: &str,
    source: &str,
    revert: bool,
    mainline: u32,
) -> Result<String> {
    let repo = Repository::open_bare(dir)?;
    Ok(replay(&repo, onto.parse()?, source.parse()?, revert, mainline)?.to_string())
}

pub fn linear_merge(dir: &Path, base: &str, head: &str, ff: bool) -> Result<String> {
    let repo = Repository::open_bare(dir)?;
    let mut onto: Oid = base.parse()?;
    let mut cursor: Oid = head.parse()?;
    let fork = repo.merge_base(onto, cursor)?;
    if fork == onto {
        return Ok(head.into());
    }
    ensure!(!ff, "fast-forward impossible");
    let mut chain = Vec::new();
    while cursor != fork {
        let commit = repo.find_commit(cursor)?;
        ensure!(
            commit.parent_count() == 1 && chain.len() < 1024,
            "linear history required"
        );
        chain.push(cursor);
        cursor = commit.parent_id(0)?;
    }
    for source in chain.into_iter().rev() {
        onto = replay(&repo, onto, source, false, 0)?;
    }
    Ok(onto.to_string())
}
