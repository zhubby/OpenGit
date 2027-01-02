// [INPUT]: 隔离裸仓中已核对类型和大小的目录树 ID，不接收来源地址或凭证
// [OUTPUT]: 逐棵核对 Git 返回的内容，按原始字节检查重名，按完整对象 ID 和子模块标记去重
// [POS]: 预检历史扫描的本地批量读取器，每个快照至多启动一个 cat-file 进程
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::{GitGroup, isolated};
use anyhow::{Context, Result, ensure};
use git2::{ObjectType as Kind, Oid};
use std::{collections::HashSet, io::Write, path::Path, process::Stdio};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

pub(super) const BATCH: usize = 64;

pub(super) struct TreeBatch {
    git: GitGroup,
    recent: RecentEntries,
    output: BufReader<tokio::process::ChildStdout>,
}

impl TreeBatch {
    pub(super) fn open(dir: &Path) -> Result<Self> {
        let mut git = GitGroup(
            isolated("file")?
                .current_dir(dir)
                .args(["cat-file", "--batch-command", "--buffer"])
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .process_group(0)
                .kill_on_drop(true)
                .spawn()
                .context("GIT_UNAVAILABLE")?,
        );
        let output = BufReader::with_capacity(65536, git.0.stdout.take().context("GIT_OUTPUT")?);
        Ok(Self {
            git,
            output,
            recent: RecentEntries::new(),
        })
    }

    pub(super) async fn visit(
        &mut self,
        trees: &[(Oid, usize)],
        mut visit: impl FnMut(Oid, bool) -> Result<()>,
    ) -> Result<()> {
        let mut input = Vec::with_capacity(4096);
        let mut header = String::with_capacity(64);
        let mut data = Vec::new();
        for chunk in trees.chunks(BATCH) {
            // --buffer 会等到 flush 才处理请求。每次写完一批再逐棵读回，不缓存整批内容。
            input.clear();
            for (id, _) in chunk {
                writeln!(input, "contents {id}")?;
            }
            input.extend_from_slice(b"flush\n");
            self.git
                .0
                .stdin
                .as_mut()
                .context("GIT_INPUT")?
                .write_all(&input)
                .await?;
            for &(id, size) in chunk {
                header.clear();
                (&mut self.output).take(80).read_line(&mut header).await?;
                ensure!(header == format!("{id} tree {size}\n"), "INVALID_TREE");
                // 大树只为本次读取分配内存，避免扩容到对象上限的两倍或一直保留到批末。
                let mut large;
                let buffer = if size >= 1024 * 1024 {
                    large = vec![0; size + 1];
                    &mut large
                } else {
                    data.resize(size + 1, 0);
                    &mut data
                };
                self.output.read_exact(buffer).await?;
                check_tree(id, buffer, |oid, module| {
                    if !self.recent.seen(oid, module) {
                        visit(Oid::from_bytes(oid)?, module)?;
                    }
                    Ok(())
                })?;
            }
        }
        Ok(())
    }

    pub(super) async fn finish(mut self) -> Result<()> {
        drop(self.git.0.stdin.take());
        ensure!(self.output.fill_buf().await?.is_empty(), "INVALID_TREE");
        ensure!(self.git.0.wait().await?.success(), "INVALID_TREE");
        Ok(())
    }
}

// 相邻版本通常共享大量文件。前两个字节只用于选槽，只有完整 ID 和子模块标记
// 都一致时才省去全局集合查询。槽位冲突时照常交给调用方去重并检查限额。
struct RecentEntries(Vec<Option<([u8; 20], bool)>>);

impl RecentEntries {
    fn new() -> Self {
        Self(vec![None; 1 << 16])
    }

    fn seen(&mut self, oid: &[u8; 20], module: bool) -> bool {
        let slot = &mut self.0[u16::from_le_bytes([oid[0], oid[1]]) as usize];
        if *slot == Some((*oid, module)) {
            return true;
        }
        *slot = Some((*oid, module));
        false
    }
}

struct Entry<'a> {
    mode: &'a [u8],
    name: &'a [u8],
    oid: &'a [u8; 20],
}

// Git 树由八进制模式、空格、以 NUL 结尾的原始名称和 20 字节对象 ID 组成。
fn next_entry<'a>(raw: &mut &'a [u8]) -> Result<Entry<'a>> {
    let end = raw.iter().position(|&c| c == 0).context("INVALID_TREE")?;
    let split = raw[..end]
        .iter()
        .position(|&c| c == b' ')
        .context("INVALID_TREE")?;
    let (oid, rest) = raw[end + 1..].split_first_chunk().context("INVALID_TREE")?;
    let entry = Entry {
        mode: &raw[..split],
        name: &raw[split + 1..end],
        oid,
    };
    *raw = rest;
    Ok(entry)
}

fn check_tree(
    id: Oid,
    response: &[u8],
    mut visit: impl FnMut(&[u8; 20], bool) -> Result<()>,
) -> Result<()> {
    let mut raw = response.strip_suffix(b"\n").context("INVALID_TREE")?;
    ensure!(Oid::hash_object(Kind::Tree, raw)? == id, "INVALID_TREE");
    let tree = raw;
    let mut previous = &b""[..];
    let mut names = None;
    while !raw.is_empty() {
        let offset = tree.len() - raw.len();
        let Entry { mode, name, oid } = next_entry(&mut raw)?;
        ensure!(
            !name.is_empty() && name.len() <= u16::MAX as usize && !name.contains(&b'/'),
            "INVALID_TREE"
        );
        if names.is_none() && previous >= name {
            // Git 按带尾斜杠的目录名排序，文件 a.c 可以排在目录 a 前。
            // 只在原始名称不再严格递增时回扫一次前缀，防止遗漏非相邻重名。
            let mut prefix = &tree[..offset];
            let mut seen = HashSet::with_capacity((offset / 40).min(4096));
            while !prefix.is_empty() {
                seen.insert(next_entry(&mut prefix)?.name);
            }
            names = Some(seen);
        }
        if let Some(names) = &mut names {
            ensure!(names.insert(name), "INVALID_TREE");
        }
        previous = name;
        let module = match mode {
            b"100644" | b"100755" | b"40000" | b"120000" => false,
            b"160000" => true,
            mode => {
                // 历史对象可能有前导零或其他文件权限，沿用 libgit2 的八进制范围。
                ensure!(
                    mode.iter().all(|c| matches!(c, b'0'..=b'7')),
                    "INVALID_TREE"
                );
                u16::from_str_radix(std::str::from_utf8(mode)?, 8).context("INVALID_TREE")?
                    == 0o160000
            }
        };
        visit(oid, module)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_full_oid_and_module_on_cache_hits() {
        let mut recent = RecentEntries::new();
        let first = [0; 20];
        let mut other = first;
        other[19] = 1;
        assert!(!recent.seen(&first, false));
        assert!(recent.seen(&first, false));
        assert!(!recent.seen(&first, true));
        assert!(!recent.seen(&first, false));
        assert!(!recent.seen(&other, false));
        assert!(!recent.seen(&first, false));
    }

    #[test]
    fn directory_order_and_nonadjacent_duplicate_names() -> Result<()> {
        let check = |entries: &[&[u8]]| -> Result<()> {
            let mut raw = Vec::new();
            for entry in entries {
                raw.extend_from_slice(entry);
                raw.push(0);
                raw.extend_from_slice(&[1; 20]);
            }
            let id = Oid::hash_object(Kind::Tree, &raw)?;
            raw.push(b'\n');
            check_tree(id, &raw, |_, _| Ok(()))
        };
        check(&[b"100644 a.c", b"40000 a", b"100644 z\xff\n"])?;
        for entries in [
            vec![&b"100644 a"[..], b"100644 a.c", b"40000 a"],
            vec![b"100644 a.c", b"40000 a", b"100644 a.c"],
            vec![b"100644 z\xff\n", b"40000 a", b"100644 z\xff\n"],
        ] {
            assert_eq!(check(&entries).unwrap_err().to_string(), "INVALID_TREE");
        }
        Ok(())
    }

    #[tokio::test]
    async fn reads_large_tree_then_next_record() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let repo = git2::Repository::init_bare(dir.path())?;
        let blob = repo.blob(b"example")?;
        let mut data = Vec::new();
        for i in 0..32_768 {
            write!(data, "100644 file-{i:05}\0")?;
            data.extend_from_slice(blob.as_bytes());
        }
        assert!(data.len() > 1024 * 1024);
        let root = repo.odb()?.write(Kind::Tree, &data)?;
        let empty = repo.treebuilder(None)?.write()?;
        let mut batch = TreeBatch::open(dir.path())?;
        let mut count = 0;
        batch
            .visit(&[(root, data.len()), (empty, 0)], |id, module| {
                assert_eq!(id, blob);
                assert!(!module);
                count += 1;
                Ok(())
            })
            .await?;
        batch.finish().await?;
        // 所有目录项都指向同一对象，只需入队一次。
        assert_eq!(count, 1);
        Ok(())
    }

    #[test]
    fn rejects_corrupt_trees_and_mismatched_responses() -> Result<()> {
        let entry = |prefix: &[u8]| [prefix, &[1; 20]].concat();
        let valid = entry(b"100644 item\0");
        let id = Oid::hash_object(Kind::Tree, &valid)?;
        let visit = |_: &[u8; 20], _| Ok(());
        assert!(check_tree(id, &valid, visit).is_err());
        assert!(check_tree(id, b"\n", visit).is_err());
        for mut raw in [
            entry(b"100644 \0"),
            entry(b"100644 a/b\0"),
            entry(b"100648 item\0"),
            entry(b"200000 item\0"),
            entry(b"100644 item"),
            valid[..valid.len() - 1].to_vec(),
            [valid.clone(), entry(b"40000 item\0")].concat(),
        ] {
            let id = Oid::hash_object(Kind::Tree, &raw)?;
            raw.push(b'\n');
            assert!(check_tree(id, &raw, visit).is_err());
        }
        Ok(())
    }

    #[tokio::test]
    async fn rejects_unexpected_size_and_missing_tree() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let repo = git2::Repository::init_bare(dir.path())?;
        let id = repo.treebuilder(None)?.write()?;
        for (id, size) in [(id, 1), (Oid::ZERO_SHA1, 0)] {
            let mut batch = TreeBatch::open(dir.path())?;
            let error = batch.visit(&[(id, size)], |_, _| Ok(())).await.unwrap_err();
            assert_eq!(error.to_string(), "INVALID_TREE");
        }
        Ok(())
    }
}
