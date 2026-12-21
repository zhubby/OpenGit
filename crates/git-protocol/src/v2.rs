// [INPUT]: 已认证的 upload-pack 流和裸仓库
// [OUTPUT]: v2 能力、等待结束包的只读引用核验、未初始化 HEAD、引用与可达对象的过滤传输
// [POS]: HTTP 每请求执行一次，SSH 和适配器复用同一连接
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::{fetch::depth_boundary, flush, line, oid, packet, read_packet};
use anyhow::{Result, bail, ensure};
use git2::{ObjectType, Oid, Repository};
use opengit_git_storage::{builder, reachable, refs, visible};
use std::{
    collections::HashSet,
    io::{BufRead, Write},
};

/// 无状态请求或持久协议连接。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionMode {
    Http,
    Connected,
    /// 导入核验仅接受一次 ls-refs，禁止拉取对象包。
    RefsOnly,
}

/// 公告服务端可处理的 v2 命令。
/// # Errors
/// 无法写入公告时返回错误。
pub fn advertise_v2(out: &mut impl Write) -> Result<()> {
    for item in [
        "version 2",
        "agent=opengit",
        "ls-refs=unborn",
        "fetch=shallow filter",
        "object-format=sha1",
    ] {
        packet(out, &format!("{item}\n"))?;
    }
    flush(out)
}

fn list(repo: &Repository, args: &[String], out: &mut impl Write) -> Result<()> {
    let prefix: Vec<_> = args
        .iter()
        .filter_map(|v| v.strip_prefix("ref-prefix "))
        .collect();
    let matches = |name: &str| prefix.is_empty() || prefix.iter().any(|p| name.starts_with(p));
    let entries = refs(repo, false)?;
    let head = repo.find_reference("HEAD")?;
    if matches("HEAD")
        && let Some(target) = head.symbolic_target()?
        && target.starts_with("refs/heads/")
    {
        let hint = if args.iter().any(|v| v == "symrefs") {
            format!(" symref-target:{target}")
        } else {
            String::new()
        };
        if let Some(tip) = entries.get(target) {
            packet(out, &format!("{tip} HEAD{hint}\n"))?;
        } else if args.iter().any(|v| v == "unborn") {
            packet(out, &format!("unborn HEAD{hint}\n"))?;
        }
    }
    let peel = args.iter().any(|v| v == "peel");
    for (name, id) in entries {
        if !matches(&name) {
            continue;
        }
        let mut entry = format!("{id} {name}");
        if peel
            && name.starts_with("refs/tags/")
            && repo.odb()?.read_header(id)?.1 == ObjectType::Tag
        {
            let peeled = repo.find_object(id, None)?.peel(ObjectType::Any)?.id();
            entry.push_str(&format!(" peeled:{peeled}"));
        }
        packet(out, &format!("{entry}\n"))?;
    }
    flush(out)
}
#[derive(Default)]
struct Fetch {
    wants: HashSet<Oid>,
    have: HashSet<Oid>,
    previous: HashSet<Oid>,
    limit: Option<usize>,
    depth: Option<u32>,
    done: bool,
    tags: bool,
}
impl Fetch {
    fn parse(args: &[String]) -> Result<Self> {
        let mut f = Self::default();
        for arg in args {
            let (key, value) = arg.split_once(' ').unwrap_or((arg, ""));
            match key {
                "want" => {
                    f.wants.insert(oid(value)?);
                }
                "have" => {
                    f.have.insert(oid(value)?);
                }
                "shallow" => {
                    f.previous.insert(oid(value)?);
                }
                "deepen" => {
                    let depth = value.parse()?;
                    ensure!(depth > 0, "depth");
                    f.depth = Some(depth);
                }
                "filter" => {
                    f.limit = Some(match value {
                        "blob:none" => 0,
                        other => other
                            .strip_prefix("blob:limit=")
                            .ok_or_else(|| anyhow::anyhow!("unsupported filter"))?
                            .parse()?,
                    })
                }
                "include-tag" => f.tags = true,
                "done" => f.done = true,
                "thin-pack" | "no-progress" | "ofs-delta" => (),
                _ => bail!("unknown fetch argument"),
            }
        }
        ensure!(!f.wants.is_empty(), "missing want");
        Ok(f)
    }

    fn send(mut self, repo: &Repository, out: &mut impl Write) -> Result<()> {
        let allowed = visible(repo)?;
        ensure!(self.wants.is_subset(&allowed), "unreachable want");
        self.have
            .retain(|oid| allowed.contains(oid) && repo.find_commit(*oid).is_ok());
        if !self.done {
            packet(out, "acknowledgments\n")?;
            if self.have.is_empty() {
                packet(out, "NAK\n")?;
                return flush(out);
            }
            for id in &self.have {
                packet(out, &format!("ACK {id}\n"))?;
            }
            packet(out, "ready\n")?;
            out.write_all(b"0001")?;
        }
        let mut boundary = self.previous.clone();
        if let Some(depth) = self.depth {
            boundary = depth_boundary(repo, &self.wants, depth)?;
            packet(out, "shallow-info\n")?;
            for id in boundary.difference(&self.previous) {
                packet(out, &format!("shallow {id}\n"))?;
            }
            for id in self.previous.difference(&boundary) {
                packet(out, &format!("unshallow {id}\n"))?;
            }
            out.write_all(b"0001")?;
        }
        let mut objects = reachable(repo, self.wants.iter().copied(), &boundary)?;
        if self.tags {
            for (name, id) in refs(repo, false)? {
                if name.starts_with("refs/tags/")
                    && repo.odb()?.read_header(id)?.1 == ObjectType::Tag
                    && objects.contains(&repo.find_object(id, None)?.peel(ObjectType::Any)?.id())
                {
                    objects.extend(reachable(repo, [id], &boundary)?);
                }
            }
        }
        let known = reachable(repo, self.have, &self.previous)?;
        let odb = repo.odb()?;
        let mut ids = Vec::new();
        for id in objects.difference(&known) {
            if let Some(limit) = self.limit
                && !self.wants.contains(id)
            {
                let (size, kind) = odb.read_header(*id)?;
                if kind == ObjectType::Blob && size >= limit {
                    continue;
                }
            }
            ids.push(*id);
        }
        packet(out, "packfile\n")?;
        builder(repo, ids)?.foreach(|data| {
            for block in data.chunks(65515) {
                if write!(out, "{:04x}\x01", block.len() + 5).is_err()
                    || out.write_all(block).is_err()
                {
                    return false;
                }
            }
            true
        })?;
        flush(out)
    }
}
/// 在一个有界的 Git 会话中响应 v2 请求。
/// # Errors
/// 拒绝无效命令、超长协商和不可见对象。
pub fn serve_v2(
    repo: &Repository,
    input: &mut impl BufRead,
    out: &mut impl Write,
    mode: SessionMode,
) -> Result<()> {
    let mut budget = 8 * 1024 * 1024_usize;
    while !input.fill_buf()?.is_empty() {
        let Some(cmd) = line(input)? else { break };
        while let Some(header) = read_packet(input, true)? {
            budget = budget
                .checked_sub(header.len() + 4)
                .ok_or_else(|| anyhow::anyhow!("header limit"))?;
        }
        let mut args = Vec::new();
        while let Some(arg) = line(input)? {
            budget = budget
                .checked_sub(arg.len() + 4)
                .ok_or_else(|| anyhow::anyhow!("argument limit"))?;
            args.push(arg);
        }
        match cmd.as_str() {
            "command=ls-refs" => list(repo, &args, out)?,
            "command=fetch" if mode != SessionMode::RefsOnly => {
                Fetch::parse(&args)?.send(repo, out)?
            }
            _ => bail!("unknown Git command"),
        }
        if mode == SessionMode::RefsOnly {
            // 等待客户端结束 ls-remote，否则较慢的客户端仍在写 flush 时可能收到 SIGPIPE。
            ensure!(
                input.fill_buf()?.is_empty() || line(input)?.is_none(),
                "only one ls-refs allowed"
            );
            break;
        }
        if mode == SessionMode::Http {
            break;
        }
    }
    Ok(())
}
