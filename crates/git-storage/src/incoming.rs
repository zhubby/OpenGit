// [INPUT]: 受限 Pack 字节流、仓库配额与已有对象
// [OUTPUT]: 分批写入的隔离包索引、区分子模块和本仓依赖的可达性校验与对象提升
// [POS]: 只在业务层完成授权和策略检查后安装包
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use anyhow::{Result, bail, ensure};
use flate2::{Decompress, FlushDecompress, Status};
use git2::{Indexer, Oid, Repository};
use std::collections::HashSet;
use std::{
    fs,
    io::{BufRead, BufWriter, Read, Write},
    path::{Path, PathBuf},
};
use tempfile::TempDir;

const STAGING: &str = "opengit-incoming-";
// 只有获得实例独占锁后才能清理上次中断遗留的隔离目录。
pub fn cleanup(dir: &Path) -> Result<()> {
    for item in fs::read_dir(dir)? {
        let item = item?;
        if item.file_type()?.is_dir()
            && item.file_name().to_str().is_some_and(|name| {
                name.strip_prefix(STAGING).is_some_and(|suffix| {
                    suffix.len() == 12 && suffix.bytes().all(|b| b.is_ascii_alphanumeric())
                })
            })
        {
            fs::remove_dir_all(item.path())?;
        }
    }
    Ok(())
}
pub struct Quarantine {
    dir: TempDir,
    bases: HashSet<Oid>,
}
impl Quarantine {
    pub(crate) fn empty(dir: &Path) -> Result<Self> {
        let tmp = tempfile::Builder::new()
            .prefix(STAGING)
            .rand_bytes(12)
            .tempdir_in(dir)?;
        Repository::init_opts(
            tmp.path(),
            git2::RepositoryInitOptions::new()
                .bare(true)
                .external_template(false)
                .initial_head("main"),
        )?;
        Ok(Self {
            dir: tmp,
            bases: HashSet::new(),
        })
    }
    pub fn path(&self) -> &Path {
        self.dir.path()
    }
    pub(crate) fn pack_dir(&self) -> PathBuf {
        self.path().join("objects/pack")
    }
    pub fn receive(repo: &Repository, input: &mut impl BufRead, limit: u64) -> Result<Self> {
        let mut tmp = Self::empty(repo.path())?;
        let odb = repo.odb()?;
        // libgit2 的连通性检查会要求子模块提交也在本仓。索引仍校验包和摘要，
        // 发布前由 validate 从所有目标引用遍历对象图，仅跳过模式 160000。
        let mut index = Indexer::new(Some(&odb), &tmp.pack_dir(), 0, false)?;
        let mut bounded = input.take(limit);
        // 解析包头和差量偏移时经常只写一个字节。合并这些写入，提交前检查尾块写入结果。
        {
            let mut writer = BufWriter::with_capacity(64 * 1024, &mut index);
            copy_pack(&mut bounded, &mut writer, limit, &mut tmp.bases)?;
            writer.flush()?;
        }
        index.commit()?;
        Ok(tmp)
    }
    pub fn validate(&self, repo: &Repository, targets: &[Oid]) -> Result<Repository> {
        let isolated = Repository::open_bare(self.path())?;
        let incoming = super::all_ids(&isolated)?;
        let public = super::visible(repo)?;
        // Indexer 会将 thin pack 的本地基对象追加到包内。只允许借用可见对象。
        let source = repo.odb()?;
        ensure!(
            self.bases
                .iter()
                .all(|id| !source.exists(*id) || public.contains(id)),
            "unadvertised delta base"
        );
        let odb = isolated.odb()?;
        odb.add_disk_alternate(
            repo.path()
                .join("objects")
                .to_str()
                .ok_or_else(|| anyhow::anyhow!("repository path"))?,
        )?;
        let graph = super::reachable(&isolated, targets.iter().copied(), &HashSet::new())?;
        ensure!(
            graph
                .iter()
                .all(|id| incoming.contains(id) || public.contains(id)),
            "unadvertised object"
        );
        ensure!(
            incoming
                .iter()
                .all(|id| graph.contains(id) || public.contains(id)),
            "unreachable objects in pack"
        );
        drop(odb);
        Ok(isolated)
    }
    pub fn promote(&self, dir: &Path) -> Result<()> {
        let dest = dir.join("objects/pack");
        for ext in ["pack", "idx"] {
            for item in fs::read_dir(self.pack_dir())? {
                let item = item?;
                if item.path().extension().is_some_and(|s| s == ext) {
                    let path = dest.join(item.file_name());
                    fs::File::open(item.path())?.sync_all()?;
                    if !path.try_exists()? {
                        fs::hard_link(item.path(), path)?;
                    }
                }
            }
        }
        fs::File::open(dest)?.sync_all()?;
        Ok(())
    }
}

// SSH 与双向流在报告推送结果前保持打开。逐个 Zlib 流定位包尾，不能等到 EOF。
fn copy_pack(
    input: &mut impl BufRead,
    out: &mut impl Write,
    limit: u64,
    bases: &mut HashSet<Oid>,
) -> Result<()> {
    fn pass<const N: usize>(input: &mut impl Read, out: &mut impl Write) -> Result<[u8; N]> {
        let mut b = [0; N];
        input.read_exact(&mut b)?;
        out.write_all(&b)?;
        Ok(b)
    }
    let mut header = [0; 12];
    input.read_exact(&mut header)?;
    ensure!(
        &header[..4] == b"PACK" && matches!(u32::from_be_bytes(header[4..8].try_into()?), 2 | 3),
        "invalid pack"
    );
    let count = u32::from_be_bytes(header[8..].try_into()?);
    ensure!(count <= 1_000_000, "too many objects");
    out.write_all(&header)?;
    let mut buf = vec![0; 65536];
    let mut total = 0u64;
    for _ in 0..count {
        let [mut b] = pass::<1>(input, out)?;
        let kind = (b >> 4) & 7;
        let mut size = u64::from(b & 15);
        let mut shift = 4;
        while b & 128 != 0 {
            ensure!(shift < 60, "object length");
            [b] = pass(input, out)?;
            size |= u64::from(b & 127) << shift;
            shift += 7;
        }
        total = total
            .checked_add(size)
            .ok_or_else(|| anyhow::anyhow!("overflow"))?;
        ensure!(
            size <= 256 * 1024 * 1024 && total <= limit.saturating_mul(16),
            "inflated pack limit"
        );
        match kind {
            1..=4 => (),
            6 => {
                let mut n = 0;
                while pass::<1>(input, out)?[0] & 128 != 0 {
                    n += 1;
                    ensure!(n < 10, "delta offset");
                }
            }
            7 => {
                bases.insert(Oid::from_bytes(&pass::<20>(input, out)?)?);
            }
            _ => bail!("object type"),
        }
        let mut inflate = Decompress::new(true);
        let mut delta = Vec::new();
        loop {
            let start = inflate.total_in();
            let produced = inflate.total_out();
            let data = input.fill_buf()?;
            ensure!(!data.is_empty(), "truncated object");
            let status = inflate.decompress(data, &mut buf, FlushDecompress::None)?;
            let n = (inflate.total_in() - start) as usize;
            ensure!(inflate.total_out() <= size, "object size");
            if kind >= 6 && delta.len() < 20 {
                let offset = (inflate.total_out() - produced) as usize;
                delta.extend_from_slice(&buf[..offset.min(20 - delta.len())]);
            }
            out.write_all(&data[..n])?;
            input.consume(n);
            if status == Status::StreamEnd {
                break;
            }
            ensure!(n > 0 || produced < inflate.total_out(), "invalid object");
        }
        ensure!(inflate.total_out() == size, "truncated object");
        if kind >= 6 {
            // 差量的条目长度只覆盖指令。另行限制重建后的对象长度。
            let mut bytes = delta.into_iter();
            let _base = delta_length(&mut bytes)?;
            let result = delta_length(&mut bytes)?;
            total = total.saturating_add(result);
            ensure!(total <= limit.saturating_mul(16), "inflated delta limit");
        }
    }
    pass::<20>(input, out)?;
    Ok(())
}

fn delta_length(bytes: &mut impl Iterator<Item = u8>) -> Result<u64> {
    let mut n = 0;
    for shift in (0..=28).step_by(7) {
        let Some(b) = bytes.next() else {
            bail!("truncated delta header")
        };
        n |= u64::from(b & 127) << shift;
        if b & 128 == 0 {
            ensure!(n <= 256 * 1024 * 1024, "delta object limit");
            return Ok(n);
        }
    }
    bail!("delta length overflow")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fragmented_pack_stops_at_trailer_and_checks_last_block() -> Result<()> {
        let source = tempfile::tempdir()?;
        let target = tempfile::tempdir()?;
        let repo = Repository::init_bare(source.path())?;
        let dest = Repository::init_bare(target.path())?;
        let data: Vec<_> = (0..65_536u32).flat_map(u32::to_le_bytes).collect();
        let id = repo.blob(&data)?;
        let mut pack = repo.packbuilder()?;
        pack.insert_object(id, None)?;
        let mut bytes = git2::Buf::new();
        pack.write_buf(&mut bytes)?;
        assert!(bytes.len() > 64 * 1024);
        let limit = bytes.len() as u64;
        let stream = [&bytes[..], b"next"].concat();
        let mut input = std::io::BufReader::with_capacity(97, stream.as_slice());
        let stage = Quarantine::receive(&dest, &mut input, limit + 4)?;
        let mut rest = Vec::new();
        input.read_to_end(&mut rest)?;
        assert_eq!(rest, b"next");
        let isolated = stage.validate(&dest, &[id])?;
        assert_eq!(isolated.find_blob(id)?.content(), data);
        assert!(Quarantine::receive(&dest, &mut &bytes[..], limit - 1).is_err());
        let mut corrupt = bytes.to_vec();
        *corrupt.last_mut().unwrap() ^= 1;
        assert!(Quarantine::receive(&dest, &mut corrupt.as_slice(), limit).is_err());
        assert!(!dest.odb()?.exists(id));
        Ok(())
    }

    // 只传树对象。子模块的提交属于外部仓库，普通文件的内容必须随包到达。
    #[test]
    fn distinguishes_gitlinks_from_missing_blobs() -> Result<()> {
        let source = tempfile::tempdir()?;
        let target = tempfile::tempdir()?;
        let repo = Repository::init_bare(source.path())?;
        let dest = Repository::init_bare(target.path())?;
        let blob = repo.blob(b"omitted")?;
        for mode in [0o160000, 0o100644] {
            let mut tree = repo.treebuilder(None)?;
            tree.insert("entry", blob, mode)?;
            let id = tree.write()?;
            let mut pack = repo.packbuilder()?;
            pack.insert_object(id, None)?;
            let mut bytes = git2::Buf::new();
            pack.write_buf(&mut bytes)?;
            let stage = Quarantine::receive(&dest, &mut &bytes[..], 65536)?;
            let result = stage.validate(&dest, &[id]);
            assert_eq!(result.is_ok(), mode == 0o160000);
            assert!(!dest.odb()?.exists(id));
        }
        Ok(())
    }
}
