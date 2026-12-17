// [INPUT]: 独立裸仓库的 SHA-1 Pack 和索引文件
// [OUTPUT]: 完整文件摘要与 Pack、索引配对校验
// [POS]: 离线检查覆盖对象读取无法发现的包尾损坏
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use anyhow::{Result, ensure};
use ring::digest::{Context, SHA1_FOR_LEGACY_USE_ONLY};
use std::{
    fs::{self, File},
    io::Read,
    path::Path,
};

// Git SHA-1 格式的索引末尾依次存储 Pack 摘要和索引自身摘要。
fn check(path: &Path, pack: Option<&[u8; 20]>) -> Result<[u8; 20]> {
    let mut file = File::open(path)?;
    let tail = if pack.is_some() { 40 } else { 20 };
    let len = file.metadata()?.len();
    ensure!(len >= tail + 12, "truncated {}", path.display());
    let mut input = (&mut file).take(len - tail);
    let mut hash = Context::new(&SHA1_FOR_LEGACY_USE_ONLY);
    let mut buf = vec![0; 65536];
    loop {
        let n = input.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
    }
    let mut expected = [0; 20];
    if let Some(id) = pack {
        file.read_exact(&mut expected)?;
        ensure!(&expected == id, "index refers to another pack");
        hash.update(&expected);
    }
    file.read_exact(&mut expected)?;
    ensure!(
        hash.finish().as_ref() == expected,
        "checksum mismatch {}",
        path.display()
    );
    Ok(expected)
}

pub(super) fn verify_packs(dir: &Path) -> Result<()> {
    ensure!(
        !dir.join("objects/info/alternates").try_exists()?,
        "external object store"
    );
    for entry in fs::read_dir(dir.join("objects/pack"))? {
        let path = entry?.path();
        match path.extension().and_then(|v| v.to_str()) {
            Some("pack") => {
                let sum = check(&path, None)?;
                check(&path.with_extension("idx"), Some(&sum))?;
            }
            Some("idx") => ensure!(path.with_extension("pack").is_file(), "orphan pack index"),
            _ => (),
        }
    }
    Ok(())
}
