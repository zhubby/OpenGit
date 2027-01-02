// [INPUT]: git2 对象库和不可变引用快照
// [OUTPUT]: 单次遍历内复用对象类型并逐条核对引用、离线完整性检查和回收
// [POS]: 协议层和维护命令共用对象图，不执行外部钩子
// [PROTOCOL]: Update this header on change, then check AGENTS.md

mod incoming;
mod integrity;
use anyhow::{Result, bail, ensure};
use git2::{ObjectType as Kind, Oid, Repository};
pub use incoming::{Quarantine, cleanup};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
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

const TYPE_CACHE_LIMIT: usize = 65_536;

// 跳过子模块指针，子模块的提交属于另一个对象库。
pub fn reachable(
    repo: &Repository,
    roots: impl IntoIterator<Item = Oid>,
    shallow: &HashSet<Oid>,
) -> Result<HashSet<Oid>> {
    let odb = repo.odb()?;
    let mut todo: Vec<_> = roots.into_iter().map(|id| (id, None)).collect();
    let mut seen = HashSet::new();
    // 历史树会反复引用同一对象。只在本次遍历缓存实际类型，限制大仓的额外内存。
    let mut kinds = HashMap::new();
    while let Some((id, expected)) = todo.pop() {
        let kind = match kinds.get(&id) {
            Some(&kind) => kind,
            None => {
                let (_, kind) = odb.read_header(id)?;
                if kinds.len() == TYPE_CACHE_LIMIT {
                    kinds.clear();
                }
                kinds.insert(id, kind);
                kind
            }
        };
        // 同一对象可能被另一条边当作不同类型使用，类型检查必须先于去重。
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_blob_must_match_every_tree_entry() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let repo = Repository::init_bare(dir.path())?;
        let blob = repo.blob(b"shared")?;
        let mut tree = repo.treebuilder(None)?;
        tree.insert("a", blob, 0o100644)?;
        tree.insert("b", blob, 0o100755)?;
        let valid = tree.write()?;
        assert_eq!(
            reachable(&repo, [valid, valid], &HashSet::new())?,
            HashSet::from([valid, blob])
        );

        // 后进先出，先按普通文件读到 blob，随后再遇到错把它当作目录的引用。
        let invalid = repo.odb()?.write(
            Kind::Tree,
            &[b"40000 dir\0".as_slice(), blob.as_bytes()].concat(),
        )?;
        let error = reachable(&repo, [invalid, valid], &HashSet::new()).unwrap_err();
        assert_eq!(error.to_string(), format!("object type mismatch {blob}"));
        Ok(())
    }

    #[test]
    fn eviction_preserves_reachability_and_type_checks() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let repo = Repository::init_bare(dir.path())?;
        let odb = repo.odb()?;
        let _memory = odb.add_new_mempack_backend(1000)?;
        let mut roots = (0..=TYPE_CACHE_LIMIT)
            .map(|i| repo.blob(&i.to_le_bytes()))
            .collect::<Result<Vec<_>, _>>()?;
        let first = *roots.last().unwrap();
        let seen = reachable(&repo, roots.iter().copied(), &HashSet::new())?;
        assert_eq!(seen, roots.iter().copied().collect());
        // 首个对象已从类型缓存中淘汰，再次遇到时仍须检查目录类型。
        let invalid = odb.write(
            Kind::Tree,
            &[b"40000 dir\0".as_slice(), first.as_bytes()].concat(),
        )?;
        roots.insert(0, invalid);
        let error = reachable(&repo, roots, &HashSet::new()).unwrap_err();
        assert_eq!(error.to_string(), format!("object type mismatch {first}"));
        Ok(())
    }
}
