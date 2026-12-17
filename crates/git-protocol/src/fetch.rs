// [INPUT]: 公开引用快照、want 和 have 协商
// [OUTPUT]: ACK、浅克隆边界和分块 Pack 输出
// [POS]: 只发送本次请求可达且接收方缺少的对象
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use opengit_git_storage::{builder, reachable};
use std::collections::VecDeque;

pub(super) fn depth_boundary(
    repo: &Repository,
    wants: &HashSet<Oid>,
    depth: u32,
) -> Result<HashSet<Oid>> {
    let mut queue = VecDeque::new();
    for id in wants {
        let tip = repo.find_object(*id, None)?.peel_to_commit()?;
        queue.push_back((tip.id(), 1));
    }
    let mut visited = HashSet::new();
    let mut boundary = HashSet::new();
    while let Some((id, n)) = queue.pop_front() {
        if !visited.insert(id) {
            continue;
        }
        let c = repo.find_commit(id)?;
        if n >= depth {
            if c.parent_count() > 0 {
                boundary.insert(id);
            }
        } else {
            queue.extend(c.parent_ids().map(|parent| (parent, n + 1)));
        }
    }
    Ok(boundary)
}
pub fn send(
    repo: &Repository,
    input: &mut impl BufRead,
    out: &mut impl Write,
    stateless: bool,
) -> Result<()> {
    let tips = refs(repo, false)?;
    let mut allowed: HashSet<_> = tips.values().copied().collect();
    for &id in tips.values() {
        if repo.odb()?.read_header(id)?.1 == ObjectType::Tag {
            allowed.insert(repo.find_object(id, None)?.peel(ObjectType::Any)?.id());
        }
    }
    let mut wants = HashSet::new();
    let mut shallow = HashSet::new();
    let mut options = HashSet::new();
    let mut depth = None;
    let mut budget = 8 * 1024 * 1024usize;
    while let Some(line) = line(input)? {
        budget = budget
            .checked_sub(line.len() + 4)
            .ok_or_else(|| anyhow::anyhow!("negotiation limit"))?;
        if let Some(rest) = line.strip_prefix("want ") {
            let mut args = rest.split_ascii_whitespace();
            let id = oid(args.next().unwrap_or(""))?;
            ensure!(allowed.contains(&id), "unadvertised want");
            if wants.is_empty() {
                options.extend(args.map(str::to_owned));
            }
            wants.insert(id);
        } else if let Some(raw) = line.strip_prefix("shallow ") {
            shallow.insert(oid(raw)?);
        } else if let Some(raw) = line.strip_prefix("deepen ") {
            let n = raw.parse::<u32>()?;
            ensure!(n > 0, "invalid depth");
            depth = Some(n);
        } else {
            anyhow::bail!("unexpected request")
        }
    }
    if wants.is_empty() {
        return Ok(());
    }
    let previous = shallow.clone();
    if let Some(depth) = depth {
        shallow = depth_boundary(repo, &wants, depth)?;
        for id in shallow.difference(&previous) {
            packet(out, &format!("shallow {id}\n"))?;
        }
        for id in previous.difference(&shallow) {
            packet(out, &format!("unshallow {id}\n"))?;
        }
        flush(out)?;
        // Smart HTTP 会在后续请求中重发 deepen，并附带 have 或 done。
        if stateless && input.fill_buf()?.is_empty() {
            return Ok(());
        }
    }
    let multi = options.contains("multi_ack_detailed");
    let mut have = HashSet::new();
    let mut common = None;
    let mut visible = None;
    loop {
        let Some(msg) = line(input)? else {
            if multi || common.is_none() {
                packet(out, "NAK\n")?;
            }
            out.flush()?;
            if stateless {
                return Ok(());
            }
            continue;
        };
        budget = budget
            .checked_sub(msg.len() + 4)
            .ok_or_else(|| anyhow::anyhow!("negotiation limit"))?;
        if msg == "done" {
            break;
        }
        let id = oid(msg.strip_prefix("have ").unwrap_or(""))?;
        if visible.is_none() {
            visible = Some(opengit_git_storage::visible(repo)?);
        }
        if visible.as_ref().is_some_and(|set| set.contains(&id)) && repo.find_commit(id).is_ok() {
            if multi {
                packet(out, &format!("ACK {id} common\n"))?;
            } else if common.is_none() {
                packet(out, &format!("ACK {id}\n"))?;
            }
            common = Some(id);
            have.insert(id);
        }
    }
    if let Some(id) = common {
        if multi {
            packet(out, &format!("ACK {id}\n"))?;
        }
    } else {
        packet(out, "NAK\n")?;
    }
    out.flush()?;
    let mut objects = reachable(repo, wants, &shallow)?;
    if options.contains("include-tag") {
        for (name, id) in tips {
            if name.starts_with("refs/tags/")
                && repo.odb()?.read_header(id)?.1 == ObjectType::Tag
                && objects.contains(&repo.find_object(id, None)?.peel(ObjectType::Any)?.id())
            {
                objects.extend(reachable(repo, [id], &shallow)?);
            }
        }
    }
    let known = reachable(repo, have, &previous)?;
    let mut pack = builder(repo, objects.difference(&known).copied())?;
    let sideband = options.contains("side-band-64k");
    pack.foreach(|data| {
        for block in data.chunks(65515) {
            if sideband && write!(out, "{:04x}\x01", block.len() + 5).is_err() {
                return false;
            }
            if out.write_all(block).is_err() {
                return false;
            }
        }
        true
    })?;
    if sideband {
        flush(out)?;
    }
    out.flush()?;
    Ok(())
}
