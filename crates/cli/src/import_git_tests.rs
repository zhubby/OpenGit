// [INPUT]: 临时裸仓中的连续提交、共享子树、历史 LFS 指针和外部子模块
// [OUTPUT]: 跨批次预检的对象数、展开字节、指针去重及异常回归
// [POS]: import_git 的扫描测试，不访问外部仓库
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

#[tokio::test]
async fn scan_history_across_tree_batches() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let repo = Repository::init_bare(dir.path())?;
    let odb = repo.odb()?;
    let author = git2::Signature::now("Import", "import@example.org")?;
    let module = Oid::from_bytes(&[0xff; 20])?;
    let lfs_oid = "c".repeat(64);
    let pointer = |size: u64| {
        repo.blob(
            format!(
                "version https://git-lfs.github.com/spec/v1\noid sha256:{lfs_oid}\nsize {size}\n"
            )
            .as_bytes(),
        )
    };
    let file = repo.blob(b"shared content")?;
    let mut shared = repo.treebuilder(None)?;
    shared.insert("file", file, 0o100644)?;
    let subtree = shared.write()?;
    let historical = pointer(7)?;
    let mut objects = vec![file, subtree, historical];
    let mut parent = None;
    // 129 棵不同的根树跨过两个完整批次。只有最早的提交含 LFS 指针。
    for revision in 0..129 {
        let mut tree = repo.treebuilder(None)?;
        tree.insert(format!("dir-{revision}"), subtree, 0o040000)?;
        tree.insert("module", module, 0o160000)?;
        if revision == 0 {
            tree.insert(&b"old \xff\nasset"[..], historical, 0o100644)?;
        }
        let root = repo.find_tree(tree.write()?)?;
        let parents = parent.iter().collect::<Vec<_>>();
        let commit = repo.commit(None, &author, &author, "revision", &root, &parents)?;
        objects.extend([root.id(), commit]);
        parent = Some(repo.find_commit(commit)?);
    }
    let tip = parent.unwrap().id().to_string();
    let mut refs = Refs::from([("refs/heads/trunk".into(), tip)]);
    let snapshot = scan(dir.path(), "trunk", refs.clone()).await?;
    let mut bytes = 0;
    for &oid in &objects {
        bytes += odb.read(oid)?.data().len() as u64;
    }
    assert_eq!(snapshot.objects, objects.len() as u64);
    assert_eq!(snapshot.bytes, bytes);
    assert_eq!(snapshot.submodules, 1);
    assert_eq!(snapshot.lfs, BTreeMap::from([(lfs_oid.clone(), 7)]));

    // 同一外部 ID 在普通文件位置必须可读，不能因曾作为子模块出现而跳过。
    let extra = |id: Oid| {
        let mut data = b"100644 asset\0".to_vec();
        data.extend_from_slice(id.as_bytes());
        odb.write(Kind::Tree, &data)
    };
    let tag = "refs/tags/extra";
    refs.insert(tag.into(), extra(module)?.to_string());
    assert!(scan(dir.path(), "trunk", refs.clone()).await.is_err());
    refs.insert(tag.into(), extra(pointer(8)?)?.to_string());
    let error = scan(dir.path(), "trunk", refs).await.err().unwrap();
    assert_eq!(error.to_string(), "LFS_CONFLICT");
    Ok(())
}
