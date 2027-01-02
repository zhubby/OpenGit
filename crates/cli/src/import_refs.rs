// [INPUT]: 已隔离认证和网络配置的 Git HTTP(S) 命令与已核准的来源地址
// [OUTPUT]: 仅请求导入范围内的 v2 引用，旧协议沿用同一 Git 连接的公告
// [POS]: Web 导入预检的首次公告，抓取后仍需独立比对本地实际引用
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::{GitGroup, scoped};
use anyhow::{Context, Result, ensure};
use std::{fmt::Write, path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader},
    process::Command,
};

const LIMIT: u64 = 4 * 1024 * 1024;

fn request() -> String {
    let mut data = String::from("0014command=ls-refs\n0001");
    for line in [
        "symrefs\n",
        "ref-prefix HEAD\n",
        "ref-prefix refs/heads/\n",
        "ref-prefix refs/tags/\n",
        "ref-prefix refs/notes/\n",
    ] {
        write!(data, "{:04x}{line}", line.len() + 4).unwrap();
    }
    data.push_str("0000");
    data
}

// 能力和公告都由 Git 的 pkt-line 组成。一次只保留当前行，拒绝截断及意外控制包。
async fn packet(reader: &mut (impl AsyncRead + Unpin)) -> Result<Option<Vec<u8>>> {
    let mut header = [0; 4];
    reader
        .read_exact(&mut header)
        .await
        .context("INVALID_REFS")?;
    if header == *b"0000" {
        return Ok(None);
    }
    ensure!(header.iter().all(u8::is_ascii_hexdigit), "INVALID_REFS");
    let n = usize::from_str_radix(std::str::from_utf8(&header)?, 16)?;
    ensure!((5..=65520).contains(&n), "INVALID_REFS");
    let mut bytes = vec![0; n - 4];
    reader
        .read_exact(&mut bytes)
        .await
        .context("INVALID_REFS")?;
    if bytes.last() == Some(&b'\n') {
        bytes.pop();
    }
    Ok(Some(bytes))
}

async fn capabilities(reader: &mut (impl AsyncRead + Unpin)) -> Result<()> {
    ensure!(
        packet(reader).await?.as_deref() == Some(b"version 2".as_slice()),
        "INVALID_REFS"
    );
    let mut list = false;
    while let Some(cap) = packet(reader).await? {
        let cap = std::str::from_utf8(&cap).context("INVALID_REFS")?;
        list |= cap == "ls-refs" || cap.starts_with("ls-refs=");
        if let Some(format) = cap.strip_prefix("object-format=") {
            ensure!(format == "sha1", "UNSUPPORTED_OBJECT_FORMAT");
        }
    }
    ensure!(list, "SOURCE_UNAVAILABLE");
    Ok(())
}

// 还原为 ls-remote --symref 的格式，让两种协议共用相同的名称、对象和数量校验。
fn record(out: &mut String, line: &[u8], legacy: bool) -> Result<()> {
    ensure!(!line.iter().any(u8::is_ascii_control), "INVALID_REFS");
    let mut fields = line.split(|c| *c == b' ');
    let oid = fields.next().context("INVALID_REFS")?;
    let name = fields.next().context("INVALID_REFS")?;
    ensure!(!name.is_empty(), "INVALID_REFS");
    if !legacy {
        ensure!(
            oid.len() == 40 && oid.iter().all(u8::is_ascii_hexdigit),
            "INVALID_REFS"
        );
    }
    // ref-prefix 只是提示。服务可以多返回引用，范围外的名称可能不是 UTF-8。
    if name != b"HEAD" && !scoped(name) {
        return Ok(());
    }
    let line = std::str::from_utf8(line).context("INVALID_REFS")?;
    ensure!(!line.chars().any(char::is_control), "INVALID_REFS");
    let mut fields = line.split(' ');
    let oid = fields.next().context("INVALID_REFS")?;
    let name = fields.next().context("INVALID_REFS")?;
    if name == "HEAD" {
        if legacy {
            if let Some(target) = oid.strip_prefix('@') {
                writeln!(out, "ref: {target}\tHEAD")?;
            }
        } else {
            for attr in fields {
                if let Some(target) = attr.strip_prefix("symref-target:") {
                    writeln!(out, "ref: {target}\tHEAD")?;
                }
            }
        }
    } else if !name.ends_with("^{}") {
        writeln!(out, "{oid}\t{name}")?;
    }
    ensure!(out.len() < LIMIT as usize, "REF_LIMIT");
    Ok(())
}

async fn exchange(group: &mut GitGroup) -> Result<String> {
    let mut input = group.0.stdin.take().context("GIT_INPUT")?;
    let output = group.0.stdout.take().context("GIT_OUTPUT")?;
    let mut reader = BufReader::new(output);
    input
        .write_all(b"stateless-connect git-upload-pack\n")
        .await?;
    let mut reply = String::new();
    (&mut reader).take(32).read_line(&mut reply).await?;
    let mut listing = String::new();
    match reply.as_str() {
        "\n" => {
            capabilities(&mut (&mut reader).take(LIMIT)).await?;
            input.write_all(request().as_bytes()).await?;
            drop(input);
            while let Some(line) = packet(&mut reader).await? {
                record(&mut listing, &line, false)?;
            }
            let mut end = [0; 4];
            reader.read_exact(&mut end).await.context("INVALID_REFS")?;
            ensure!(&end == b"0002", "INVALID_REFS");
        }
        "fallback\n" => {
            // v0/v1 的能力探测已经带回公告。直接 list，避免再访问一次来源。
            input.write_all(b"list\n\n").await?;
            drop(input);
            // 旧协议无法请求前缀。按行跳过无关引用，仅将导入范围内的记录计入输出预算。
            let mut line = Vec::new();
            loop {
                line.clear();
                (&mut reader)
                    .take(65536)
                    .read_until(b'\n', &mut line)
                    .await?;
                let line = line.strip_suffix(b"\n").context("INVALID_REFS")?;
                if line.is_empty() {
                    break;
                }
                record(&mut listing, line, true)?;
            }
        }
        _ => anyhow::bail!("SOURCE_UNAVAILABLE"),
    }
    ensure!(reader.fill_buf().await?.is_empty(), "INVALID_REFS");
    ensure!(group.0.wait().await?.success(), "SOURCE_UNAVAILABLE");
    Ok(listing)
}

pub(super) async fn list(dir: &Path, mut cmd: Command, url: &str) -> Result<String> {
    let helper = if url.starts_with("https://") {
        "remote-https"
    } else {
        "remote-http"
    };
    let mut group = GitGroup(
        cmd.current_dir(dir)
            .args([helper, "origin", url])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .process_group(0)
            .kill_on_drop(true)
            .spawn()
            .context("GIT_UNAVAILABLE")?,
    );
    tokio::time::timeout(Duration::from_secs(900), exchange(&mut group))
        .await
        .context("GIT_TIMEOUT")?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import_git::advertised;

    #[tokio::test]
    async fn rejects_truncated_or_invalid_protocol_packets() {
        assert!(
            capabilities(&mut &b"000eversion 2\n0005\xff0000"[..])
                .await
                .is_err()
        );
        for bytes in ["000", "0001", "0002", "0004", "0008abc", "ffff", "+005a"] {
            assert!(packet(&mut bytes.as_bytes()).await.is_err());
        }
    }

    #[tokio::test]
    async fn checks_version_listing_and_object_format() {
        let prefix = "000eversion 2\n";
        let supported = format!("{prefix}0013ls-refs=unborn\n0000");
        capabilities(&mut supported.as_bytes()).await.unwrap();
        for input in [
            "000eversion 1\n000cls-refs\n0000".to_string(),
            format!("{prefix}0000"),
            format!("{prefix}000cls-refs\n0019object-format=sha256\n0000"),
        ] {
            assert!(capabilities(&mut input.as_bytes()).await.is_err());
        }
    }

    #[test]
    fn legacy_and_v2_preserve_the_same_scoped_refs() -> Result<()> {
        let id = "a".repeat(40);
        let mut listings = Vec::new();
        for legacy in [false, true] {
            let mut out = String::new();
            let head = if legacy {
                "@refs/heads/trunk HEAD".to_owned()
            } else {
                format!("{id} HEAD symref-target:refs/heads/trunk")
            };
            record(&mut out, head.as_bytes(), legacy)?;
            for name in [
                "refs/heads/trunk",
                "refs/tags/v1",
                "refs/notes/commits",
                "refs/merge-requests/1/head",
            ] {
                record(&mut out, format!("{id} {name}").as_bytes(), legacy)?;
            }
            if legacy {
                record(&mut out, format!("{id} refs/tags/v1^{{}}").as_bytes(), true)?;
            }
            let (branch, refs) = advertised(&out)?;
            assert_eq!(branch.as_deref(), Some("trunk"));
            assert_eq!(refs.len(), 3);
            listings.push(refs);
        }
        assert_eq!(listings[0], listings[1]);
        Ok(())
    }

    #[test]
    fn ignores_unrelated_binary_names_but_rejects_invalid_scoped_names() {
        for legacy in [false, true] {
            let mut out = String::new();
            let id = "a".repeat(40);
            let line = |namespace| {
                let mut bytes = format!("{id} refs/{namespace}/").into_bytes();
                bytes.push(0xff);
                bytes
            };
            record(&mut out, &line("merge-requests"), legacy).unwrap();
            assert!(out.is_empty());
            assert!(record(&mut out, &line("heads"), legacy).is_err());
            let valid = format!("{id} refs/heads/main");
            out = "a".repeat(LIMIT as usize - 1);
            assert_eq!(
                record(&mut out, valid.as_bytes(), legacy)
                    .unwrap_err()
                    .to_string(),
                "REF_LIMIT"
            );
        }
    }

    #[test]
    fn malformed_and_duplicate_refs_cannot_create_a_snapshot() -> Result<()> {
        let id = "a".repeat(40);
        let mut out = String::new();
        for bad in [
            format!("{id} refs/heads/x\n{id} refs/heads/y"),
            format!("{id} HEAD symref-target:refs/heads/x\tHEAD"),
            "ERR unauthorized".to_owned(),
        ] {
            assert!(record(&mut out, bad.as_bytes(), false).is_err());
        }
        for _ in 0..2 {
            record(&mut out, format!("{id} refs/heads/x").as_bytes(), false)?;
        }
        assert!(advertised(&out).is_err());
        Ok(())
    }
}
