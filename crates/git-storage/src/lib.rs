// [INPUT]: git2 对象库和不可变引用快照
// [OUTPUT]: 可达对象遍历、离线完整性检查和回收
// [POS]: 协议层和维护命令共用对象图，不执行外部钩子
// [PROTOCOL]: Update this header on change, then check AGENTS.md

mod incoming;
mod integrity;
use anyhow::{Result, bail, ensure};
use git2::{ObjectType as Kind, Oid, Repository};
pub use incoming::{Quarantine, cleanup};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    path::Path,
};

pub fn review_ref(key: &str) -> bool {
    key.starts_with("refs/opengit/mr/")
}

pub fn refs(repo: &Repository, internal: bool) -> Result<BTreeMap<String, Oid>> {
    let mut out = BTreeMap::new();
    for reference in repo.references()? {
        let r = reference?;
        let key = r.name()?;
        if internal
            || key.starts_with("refs/heads/")
            || key.starts_with("refs/tags/")
            || key.starts_with("refs/notes/")
        {
            ensure!(r.symbolic_target()?.is_none(), "indirect ref");
            out.insert(
                key.to_owned(),
                r.target()
                    .ok_or_else(|| anyhow::anyhow!("missing target"))?,
            );
        }
    }
    Ok(out)
}

// 跳过子模块指针，子模块的提交属于另一个对象库。
pub fn reachable(
    repo: &Repository,
    roots: impl IntoIterator<Item = Oid>,
    shallow: &HashSet<Oid>,
) -> Result<HashSet<Oid>> {
    let odb = repo.odb()?;
    let mut todo: Vec<_> = roots.into_iter().map(|id| (id, None)).collect();
    let mut seen = HashSet::new();
    while let Some((id, expected)) = todo.pop() {
        let (_, kind) = odb.read_header(id)?;
        ensure!(
            expected.is_none_or(|k| k == kind),
            "object type mismatch {id}"
        );
        if !seen.insert(id) {
            continue;
        }
        match kind {
            Kind::Commit => {
                let commit = repo.find_commit(id)?;
                todo.push((commit.tree_id(), Some(Kind::Tree)));
                if !shallow.contains(&id) {
                    todo.extend(commit.parent_ids().map(|oid| (oid, Some(Kind::Commit))));
                }
            }
            Kind::Tag => {
                let tag = repo.find_tag(id)?;
                todo.push((tag.target_id(), tag.target_type()));
            }
            Kind::Tree => {
                let mut names = HashSet::new();
                for entry in repo.find_tree(id)?.iter() {
                    let name = entry.name_bytes();
                    ensure!(
                        !matches!(name, b"" | b"." | b"..")
                            && !name.eq_ignore_ascii_case(b".git")
                            && !name.contains(&b'/')
                            && names.insert(name.to_owned()),
                        "unsafe tree"
                    );
                    let expected = match entry.filemode_raw() {
                        0o160000 => continue,
                        0o040000 => Kind::Tree,
                        0o100644 | 0o100755 | 0o120000 => Kind::Blob,
                        _ => bail!("invalid tree mode"),
                    };
                    todo.push((entry.id(), Some(expected)));
                }
            }
            Kind::Blob => (),
            _ => bail!("unknown object type"),
        }
    }
    Ok(seen)
}

pub fn visible(repo: &Repository) -> Result<HashSet<Oid>> {
    reachable(repo, refs(repo, false)?.into_values(), &HashSet::new())
}

fn all_ids(repo: &Repository) -> Result<HashSet<Oid>> {
    let mut ids = HashSet::new();
    repo.odb()?.foreach(|id| {
        ids.insert(*id);
        true
    })?;
    Ok(ids)
}
pub fn verify(dir: &Path) -> Result<()> {
    let repo = Repository::open_bare(dir)?;
    integrity::verify_packs(dir)?;
    let head = repo.find_reference("HEAD")?;
    ensure!(
        head.symbolic_target()?.is_some_and(
            |key| key.starts_with("refs/heads/") && git2::Reference::is_valid_name(key)
        ),
        "invalid HEAD"
    );
    let roots = refs(&repo, true)?;
    for (key, id) in &roots {
        if key.starts_with("refs/heads/") || review_ref(key) {
            repo.find_commit(*id)?;
        }
    }
    let odb = repo.odb()?;
    let mut ids = all_ids(&repo)?;
    ids.extend(roots.into_values());
    for id in &ids {
        let obj = odb.read(*id)?;
        ensure!(
            Oid::hash_object(obj.kind(), obj.data())? == *id,
            "corrupt object {id}"
        );
    }
    reachable(&repo, ids, &HashSet::new())?;
    Ok(())
}

pub fn builder(
    repo: &Repository,
    ids: impl IntoIterator<Item = Oid>,
) -> Result<git2::PackBuilder<'_>> {
    let mut pack = repo.packbuilder()?;
    pack.set_threads(1);
    for id in ids {
        pack.insert_object(id, None)?;
    }
    Ok(pack)
}

// 新包先单独读回，随后只删除已有替代副本的旧包。中断不会丢失可达对象。
pub fn gc(dir: &Path) -> Result<()> {
    let repo = Repository::open_bare(dir)?;
    let root = dir.join("objects");
    let packs = root.join("pack");
    let references = refs(&repo, true)?;
    let mut roots: Vec<_> = references.values().copied().collect();
    for name in references.keys().map(String::as_str).chain(["HEAD"]) {
        if repo.reference_has_log(name)? {
            for e in repo.reflog(name)?.iter() {
                roots.extend(
                    [e.id_old(), e.id_new()]
                        .into_iter()
                        .filter(|id| !id.is_zero() && repo.odb().is_ok_and(|db| db.exists(*id))),
                );
            }
        }
    }
    let live = reachable(&repo, roots, &HashSet::new())?;
    let mut stale = Vec::new();
    for item in fs::read_dir(&packs)? {
        let file = item?.path();
        if file.extension().is_some_and(|x| x == "pack") {
            ensure!(
                !file.with_extension("keep").exists() && !file.with_extension("promisor").exists(),
                "preserved pack"
            );
            stale.push(file);
        }
    }
    let mut loose = Vec::new();
    for id in all_ids(&repo)? {
        let hash = id.to_string();
        let file = root.join(&hash[..2]).join(&hash[2..]);
        if file.is_file() {
            loose.push(file)
        }
    }
    let stage = Quarantine::empty(dir)?;
    if !live.is_empty() {
        builder(&repo, live.iter().copied())?.write(&stage.pack_dir(), 0)?;
        let copy = Repository::open_bare(stage.path())?;
        ensure!(all_ids(&copy)? == live, "incomplete repack");
        verify(stage.path())?;
        stage.promote(dir)?;
    }
    drop(repo);
    // 删除过期的辅助索引，防止仍指向旧 pack。
    for file in [
        packs.join("multi-pack-index"),
        root.join("info/commit-graph"),
    ] {
        if file.is_file() {
            fs::remove_file(file)?;
        }
    }
    fs::File::open(&packs)?.sync_all()?;
    for path in stale {
        if stage.pack_dir().join(path.file_name().unwrap()).exists() {
            continue;
        }
        for ext in ["idx", "rev", "bitmap", "pack"] {
            let file = path.with_extension(ext);
            if file.is_file() {
                fs::remove_file(file)?;
            }
        }
    }
    for file in loose {
        fs::remove_file(file)?;
    }
    verify(dir)
}
