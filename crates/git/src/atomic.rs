// [INPUT]: 单写锁内已复核的引用集合与对象提升回调
// [OUTPUT]: 一次同卷改名提交整组分支、标签和 Notes
// [POS]: 先固化旧值再移除松散引用，提交点之前始终可读旧值
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use anyhow::{Result, ensure};
use git2::{Oid, Repository};
use std::{collections::BTreeMap, fs, io::Write, path::Path};

fn persist(dir: &Path, refs: &BTreeMap<String, Oid>) -> Result<()> {
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    writeln!(tmp, "# pack-refs with: sorted ")?;
    for (key, id) in refs {
        ensure!(
            git2::Reference::is_valid_name(key) && key.starts_with("refs/"),
            "invalid ref"
        );
        writeln!(tmp, "{id} {key}")?;
    }
    tmp.as_file().sync_all()?;
    tmp.persist(dir.join("packed-refs"))?;
    fs::File::open(dir)?.sync_all()?;
    Ok(())
}

pub(super) fn replace(
    repo: &Repository,
    changes: &[(&str, Oid, Oid)],
    prepare: impl FnOnce() -> Result<()>,
) -> Result<()> {
    let dir = repo.path();
    let previous = opengit_git_storage::refs(repo, true)?;
    let mut next = previous.clone();
    for &(name, _, new) in changes {
        if new.is_zero() {
            next.remove(name);
        } else {
            next.insert(name.into(), new);
        }
    }
    for name in next.keys() {
        for (i, _) in name.match_indices('/') {
            ensure!(!next.contains_key(&name[..i]), "conflicting ref names");
        }
    }
    ensure!(
        !dir.join("packed-refs.lock").try_exists()?,
        "packed refs locked"
    );
    persist(dir, &previous)?;
    for &(name, _, _) in changes {
        let path = dir.join(name);
        if path.try_exists()? {
            fs::remove_file(&path)?;
            if let Some(parent) = path.parent() {
                fs::File::open(parent)?.sync_all()?;
            }
        }
    }
    prepare()?;
    persist(dir, &next)
}
