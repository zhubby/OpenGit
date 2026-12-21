// [INPUT]: 已授权仓库、Git 双向字节流与写入回调
// [OUTPUT]: Git v0 引用公告、可强制原子协商的上传与接收状态
// [POS]: 仅解释协议。引用写入必须经过业务回调
// [PROTOCOL]: Update this header on change, then check AGENTS.md

mod fetch;
mod v2;
use anyhow::{Result, ensure};
use git2::{ObjectType, Oid, Repository};
use opengit_git_storage::{Quarantine, refs};
use std::{
    collections::HashSet,
    io::{BufRead, Write},
};
pub use v2::{SessionMode, advertise_v2, serve_v2};

pub struct Update {
    pub key: String,
    pub old: Oid,
    pub new: Oid,
}

pub fn advertise(repo: &Repository, push: bool, out: &mut impl Write) -> Result<()> {
    let mut entries = refs(repo, false)?;
    let mut caps = if push {
        "report-status delete-refs ofs-delta atomic push-options".to_owned()
    } else {
        let mut caps =
            "multi_ack_detailed side-band-64k ofs-delta shallow include-tag no-progress".to_owned();
        let head = repo.find_reference("HEAD")?;
        if let Some(name) = head.symbolic_target()?
            && let Some(id) = entries.get(name)
        {
            caps.push_str(&format!(" symref=HEAD:{name}"));
            entries.insert("HEAD".into(), *id);
        }
        caps
    };
    caps.push_str(" object-format=sha1 agent=opengit");
    if entries.is_empty() && push {
        entries.insert("capabilities^{}".into(), Oid::ZERO_SHA1);
    }
    for (i, (name, id)) in entries.into_iter().enumerate() {
        let mut line = format!("{id} {name}");
        if i == 0 {
            line.push('\0');
            line.push_str(&caps);
        }
        packet(out, &format!("{line}\n"))?;
        if !push
            && name.starts_with("refs/tags/")
            && repo.odb()?.read_header(id)?.1 == ObjectType::Tag
        {
            let target = repo.find_object(id, None)?.peel(ObjectType::Any)?.id();
            packet(out, &format!("{target} {name}^{{}}\n"))?;
        }
    }
    flush(out)
}
fn flush(w: &mut impl Write) -> Result<()> {
    w.write_all(b"0000")?;
    w.flush()?;
    Ok(())
}
fn packet(w: &mut impl Write, line: &str) -> Result<()> {
    ensure!(line.len() <= 65516, "packet size");
    write!(w, "{:04x}{line}", line.len() + 4)?;
    Ok(())
}
fn line(reader: &mut impl BufRead) -> Result<Option<String>> {
    read_packet(reader, false)
}
fn read_packet(reader: &mut impl BufRead, header: bool) -> Result<Option<String>> {
    let mut len = [0; 4];
    // 报文边界只在 v2 请求头内允许分隔包。
    reader.read_exact(&mut len)?;
    ensure!(len.iter().all(u8::is_ascii_hexdigit), "packet header");
    let n = usize::from_str_radix(std::str::from_utf8(&len)?, 16)?;
    if n == 0 || (header && n == 1) {
        return Ok(None);
    }
    ensure!((5..=65520).contains(&n), "packet length");
    let mut data = vec![0; n - 4];
    reader.read_exact(&mut data)?;
    if data.last() == Some(&b'\n') {
        data.pop();
    }
    Ok(Some(String::from_utf8(data)?))
}
fn oid(text: &str) -> Result<Oid> {
    ensure!(
        text.len() == 40 && text.bytes().all(|b| b.is_ascii_hexdigit()),
        "expected SHA-1"
    );
    Ok(Oid::from_str(text)?)
}

pub fn receive(
    repo: &Repository,
    input: &mut impl BufRead,
    out: &mut impl Write,
    limit: u64,
    publish: impl FnOnce(&[Update], Option<&Quarantine>, &[String]) -> Result<()>,
) -> Result<()> {
    receive_with_policy(repo, input, out, limit, false, publish)
}

/// 导入会话必须协商原子提交，现有普通推送继续接受兼容客户端。
/// # Errors
/// 协议格式错误、未协商要求的能力、输入输出失败或提交被拒绝。
pub fn receive_with_policy(
    repo: &Repository,
    input: &mut impl BufRead,
    out: &mut impl Write,
    limit: u64,
    require_atomic: bool,
    publish: impl FnOnce(&[Update], Option<&Quarantine>, &[String]) -> Result<()>,
) -> Result<()> {
    let mut batch = Vec::new();
    let mut report = false;
    let mut atomic = false;
    let mut options_enabled = false;
    let mut names = HashSet::new();
    while let Some(line) = line(input)? {
        ensure!(batch.len() < 4096, "too many updates");
        let cmd = if let Some((cmd, options)) = line.split_once('\0') {
            ensure!(batch.is_empty(), "unexpected capabilities");
            atomic = options.split_ascii_whitespace().any(|v| v == "atomic");
            options_enabled = options
                .split_ascii_whitespace()
                .any(|v| v == "push-options");
            report = options
                .split_ascii_whitespace()
                .any(|opt| opt == "report-status");
            cmd
        } else {
            &line
        };
        let mut fields = cmd.split(' ');
        let old = oid(fields.next().unwrap_or(""))?;
        let new = oid(fields.next().unwrap_or(""))?;
        let key = fields.next().unwrap_or("");
        ensure!(
            fields.next().is_none()
                && old != new
                && key.len() < 512
                && !key.contains('\0')
                && (key.starts_with("refs/heads/")
                    || key.starts_with("refs/tags/")
                    || key.starts_with("refs/notes/"))
                && git2::Reference::is_valid_name(key)
                && names.insert(key.to_owned()),
            "invalid ref"
        );
        batch.push(Update {
            key: key.into(),
            old,
            new,
        });
    }
    if batch.is_empty() {
        return Ok(());
    }
    ensure!(!require_atomic || atomic, "atomic import required");
    let mut options = Vec::new();
    if options_enabled {
        while let Some(opt) = line(input)? {
            ensure!(
                options.len() < 32 && opt.len() <= 1024 && !opt.contains(['\0', '\n']),
                "invalid push option"
            );
            options.push(opt);
        }
    }
    let stage = if batch.iter().any(|update| !update.new.is_zero()) {
        match Quarantine::receive(repo, input, limit) {
            Ok(stage) => Some(stage),
            Err(err) => {
                if !report {
                    return Err(err);
                }
                packet(out, "unpack invalid pack or quota exceeded\n")?;
                for change in batch {
                    packet(out, &format!("ng {} unpack failed\n", change.key))?;
                }
                return flush(out);
            }
        }
    } else {
        None
    };
    let result = publish(&batch, stage.as_ref(), &options);
    if !report {
        return result;
    }
    packet(out, "unpack ok\n")?;
    for change in batch {
        let msg = if result.is_ok() {
            format!("ok {}\n", change.key)
        } else {
            format!(
                "ng {} rejected by repository policy or stale ref\n",
                change.key
            )
        };
        packet(out, &msg)?;
    }
    flush(out)
}
pub use fetch::send;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejected_upload_does_not_publish() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let repo = Repository::init_bare(tmp.path())?;
        let id = repo.blob(b"unpublished")?;
        let mut input = Vec::new();
        packet(
            &mut input,
            &format!("{} {id} refs/tags/v1\0report-status\n", Oid::ZERO_SHA1),
        )?;
        flush(&mut input)?;
        let mut builder = repo.packbuilder()?;
        builder.insert_object(id, None)?;
        let mut pack = git2::Buf::new();
        builder.write_buf(&mut pack)?;
        let end = pack.len();
        let mut bad = pack.to_vec();
        bad[end - 1] ^= 1;
        for (bytes, limit) in [
            (&pack[..end - 5], 65536),
            (&bad[..], 65536),
            (&pack[..], 20),
        ] {
            let mut output = Vec::new();
            let request = [input.as_slice(), bytes].concat();
            receive(
                &repo,
                &mut request.as_slice(),
                &mut output,
                limit,
                |_, _, _| panic!("published broken pack"),
            )?;
            assert!(String::from_utf8(output)?.contains("ng refs/tags/v1 unpack failed"));
            assert!(repo.find_reference("refs/tags/v1").is_err());
            assert!(std::fs::read_dir(repo.path())?.all(|entry| {
                !entry
                    .unwrap()
                    .file_name()
                    .to_string_lossy()
                    .starts_with("opengit-incoming-")
            }));
        }
        Ok(())
    }

    #[test]
    fn private_objects_are_not_advertised_or_fetchable() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let repo = Repository::init_bare(tmp.path())?;
        let hidden = repo.blob(b"review")?;
        repo.reference("refs/opengit/mr/1/example", hidden, false, "pending")?;
        let mut output = Vec::new();
        advertise(&repo, false, &mut output)?;
        assert_eq!(output, b"0000");
        let mut input = Vec::new();
        packet(&mut input, &format!("want {hidden}\n"))?;
        flush(&mut input)?;
        packet(&mut input, "done\n")?;
        assert!(send(&repo, &mut input.as_slice(), &mut output, false).is_err());
        assert_eq!(output, b"0000");
        Ok(())
    }
}
