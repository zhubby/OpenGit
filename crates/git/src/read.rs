// [INPUT]: 已解析的提交 ID、相对路径和查询参数
// [OUTPUT]: 有界代码数据、模板列表和 tar 字节
// [POS]: 只读取对象库，不检出文件或执行过滤器
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use anyhow::{Result, ensure};
use git2::{BlameOptions, DiffFormat, DiffOptions, ObjectType, Oid, Repository, Tree};
use std::{ffi::OsStr, io::Write, os::unix::ffi::OsStrExt, path::Path};

pub struct Query<'a> {
    pub action: &'a str,
    pub rev: &'a str,
    pub base: &'a str,
    pub path: &'a str,
    pub skip: usize,
    pub limit: usize,
    pub text: &'a str,
}
const MAX: usize = 2 * 1024 * 1024;
#[derive(Default)]
struct Output(Vec<u8>);
impl Write for Output {
    fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
        self.0
            .extend_from_slice(&b[..b.len().min(MAX + 1 - self.0.len())]);
        Ok(b.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}
fn walk(
    repo: &Repository,
    tree: &Tree,
    prefix: &Path,
    depth: usize,
    visit: &mut impl FnMut(&Path, Oid, i32) -> Result<bool>,
) -> Result<bool> {
    ensure!(depth < 256, "excessive tree depth");
    for e in tree.iter() {
        let path = prefix.join(OsStr::from_bytes(e.name_bytes()));
        if !visit(&path, e.id(), e.filemode())? {
            return Ok(false);
        }
        if e.kind() == Some(ObjectType::Tree)
            && !walk(repo, &repo.find_tree(e.id())?, &path, depth + 1, visit)?
        {
            return Ok(false);
        }
    }
    Ok(true)
}
pub fn templates(dir: &Path) -> Result<Vec<String>> {
    let repo = Repository::open_bare(dir)?;
    let tree = repo.head()?.peel_to_tree()?;
    let root = repo.find_tree(tree.get_path(Path::new(".github/ISSUE_TEMPLATE"))?.id())?;
    let mut out = vec![];
    walk(&repo, &root, Path::new(""), 0, &mut |path, _, mode| {
        if mode != 0o040000 {
            out.push(path.to_string_lossy().into_owned());
        }
        Ok(true)
    })?;
    Ok(out)
}
fn identity(out: &mut Output, key: &str, sig: git2::Signature<'_>) -> Result<()> {
    let time = sig.when();
    let offset = time.offset_minutes().unsigned_abs();
    let sign = if time.offset_minutes() < 0 { '-' } else { '+' };
    writeln!(
        out,
        "{key} {}\n{key}-mail <{}>\n{key}-time {}\n{key}-tz {sign}{:02}{:02}",
        sig.name()?,
        sig.email()?,
        time.seconds(),
        offset / 60,
        offset % 60
    )?;
    Ok(())
}
pub fn query(dir: &Path, q: Query) -> Result<(Vec<u8>, bool)> {
    let repo = Repository::open_bare(dir)?;
    let mut out = Output::default();
    if q.action == "refs" {
        for (key, id) in opengit_git_storage::refs(&repo, false)? {
            writeln!(out, "{key} {id}")?;
        }
    } else {
        let id = Oid::from_str(q.rev)?;
        let root = repo.find_commit(id)?.tree()?;
        let field = |name: &str| root.get_path(Path::new(name)).map(|e| e.id());
        match q.action {
            "file" | "security" => {
                let oid = if q.action == "file" {
                    field(q.path)?
                } else {
                    if q.path.is_empty() {
                        ["SECURITY.md", ".github/SECURITY.md", "docs/SECURITY.md"]
                            .into_iter()
                            .find_map(|p| field(p).ok())
                            .ok_or_else(|| anyhow::anyhow!("no policy"))?
                    } else {
                        ensure!(
                            matches!(
                                q.path,
                                "SECURITY.md" | ".github/SECURITY.md" | "docs/SECURITY.md"
                            ),
                            "invalid security path"
                        );
                        field(q.path)?
                    }
                };
                out.write_all(repo.find_blob(oid)?.content())?;
            }
            "tree" => {
                let tree = if q.path.is_empty() {
                    root
                } else {
                    repo.find_tree(field(q.path)?)?
                };
                for e in tree.iter() {
                    let kind = e.kind().ok_or_else(|| anyhow::anyhow!("object type"))?;
                    let size = if kind == ObjectType::Blob {
                        repo.odb()?.read_header(e.id())?.0.to_string()
                    } else {
                        "-".into()
                    };
                    writeln!(
                        out,
                        "{:06o} {} {} {:>7}\t{}",
                        e.filemode(),
                        kind.str(),
                        e.id(),
                        size,
                        e.name()?
                    )?;
                }
            }
            "log" => {
                let mut walk = repo.revwalk()?;
                walk.push(id)?;
                let mut skip = q.skip;
                let mut limit = q.limit;
                for rev in walk {
                    let c = repo.find_commit(rev?)?;
                    if !q.path.is_empty() {
                        let key = Path::new(q.path);
                        let current = c.tree()?.get_path(key).ok().map(|e| e.id());
                        let previous = c
                            .parent(0)
                            .and_then(|p| p.tree())
                            .and_then(|t| t.get_path(key))
                            .ok()
                            .map(|e| e.id());
                        if current == previous {
                            continue;
                        }
                    }
                    if skip > 0 {
                        skip -= 1;
                        continue;
                    }
                    if limit == 0 {
                        break;
                    }
                    limit -= 1;
                    writeln!(
                        out,
                        "{}\t{}\t{}\t{}",
                        c.id(),
                        c.author().name()?,
                        c.author().when().seconds(),
                        c.summary()?.unwrap_or("")
                    )?;
                }
            }
            "diff" => {
                let base = repo.find_commit(Oid::from_str(q.base)?)?.tree()?;
                let mut opts = DiffOptions::new();
                if !q.path.is_empty() {
                    opts.disable_pathspec_match(true).pathspec(q.path);
                }
                let diff = repo.diff_tree_to_tree(Some(&base), Some(&root), Some(&mut opts))?;
                let result = diff.print(DiffFormat::Patch, |_, _, line| {
                    if matches!(line.origin(), '+' | '-' | ' ') {
                        let _ = out.write_all(&[line.origin() as u8]);
                    }
                    let _ = out.write_all(line.content());
                    out.0.len() <= MAX
                });
                if out.0.len() <= MAX {
                    result?;
                }
            }
            "blame" => {
                let blob = repo.find_blob(field(q.path)?)?;
                let blame = repo.blame_file(
                    Path::new(q.path),
                    Some(BlameOptions::new().newest_commit(id)),
                )?;
                for (n, line) in blob.content().split_inclusive(|b| *b == b'\n').enumerate() {
                    let h = blame
                        .get_line(n + 1)
                        .ok_or_else(|| anyhow::anyhow!("blame line"))?;
                    let c = repo.find_commit(h.final_commit_id())?;

                    let orig = h.orig_start_line() + n + 1 - h.final_start_line();
                    write!(out, "{} {} {}", c.id(), orig, n + 1)?;
                    if n + 1 == h.final_start_line() {
                        write!(out, " {}", h.lines_in_hunk())?;
                    }
                    writeln!(out)?;
                    identity(&mut out, "author", c.author())?;
                    identity(&mut out, "committer", c.committer())?;
                    writeln!(out, "summary {}", c.summary()?.unwrap_or(""))?;
                    if h.is_boundary() {
                        writeln!(out, "boundary")?;
                    }
                    let name = h.path().unwrap_or(Path::new(q.path));
                    write!(out, "filename {}\n\t", name.display())?;
                    out.write_all(line)?;
                    if !line.ends_with(b"\n") {
                        writeln!(out)?;
                    }
                    if out.0.len() > MAX {
                        break;
                    }
                }
            }
            "search" => {
                ensure!(!q.text.is_empty(), "empty query");
                walk(&repo, &root, Path::new(""), 0, &mut |path, oid, mode| {
                    if mode == 0o040000 || mode == 0o160000 || !path.starts_with(q.path) {
                        return Ok(true);
                    }
                    let blob = repo.find_blob(oid)?;
                    if blob.is_binary() {
                        return Ok(true);
                    }
                    for (i, line) in blob.content().split(|b| *b == b'\n').enumerate() {
                        if line.windows(q.text.len()).any(|w| w == q.text.as_bytes()) {
                            write!(out, "{}:{}:{}:", id, path.display(), i + 1)?;
                            out.write_all(line)?;
                            out.write_all(b"\n")?;
                            if out.0.len() > MAX {
                                return Ok(false);
                            }
                        }
                    }
                    Ok(true)
                })?;
            }
            _ => anyhow::bail!("unsupported action"),
        }
    }
    let truncated = out.0.len() > MAX;
    out.0.truncate(MAX);
    Ok((out.0, truncated))
}

pub fn archive(dir: &Path, rev: &str, output: impl Write) -> Result<()> {
    let repo = Repository::open_bare(dir)?;
    let commit = repo.find_commit(Oid::from_str(rev)?)?;
    let mut tar = tar::Builder::new(output);
    walk(
        &repo,
        &commit.tree()?,
        Path::new(""),
        0,
        &mut |path, oid, mode| {
            let mut h = tar::Header::new_gnu();
            h.set_mode(mode as u32 & 0o777);
            h.set_mtime(commit.time().seconds().max(0) as u64);
            h.set_size(0);
            match mode {
                0o040000 | 0o160000 => {
                    h.set_entry_type(tar::EntryType::Directory);
                    h.set_mode(0o755);
                    tar.append_data(&mut h, path, std::io::empty())?;
                }
                0o120000 => {
                    h.set_entry_type(tar::EntryType::Symlink);
                    let blob = repo.find_blob(oid)?;
                    tar.append_link(&mut h, path, OsStr::from_bytes(blob.content()))?;
                }
                _ => {
                    let blob = repo.find_blob(oid)?;
                    h.set_size(blob.size() as u64);
                    tar.append_data(&mut h, path, blob.content())?;
                }
            }
            Ok(true)
        },
    )?;
    tar.finish()?;
    Ok(())
}
