// [INPUT]: 已解析的提交 ID、相对路径和查询参数
// [OUTPUT]: 有界目录和代码数据、复用首父路径条目的提交历史与完整记录的作者回调、父提交补丁、模板列表和 tar/ZIP 归档
// [POS]: 只读取对象库，不检出文件或执行过滤器
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use anyhow::{Result, ensure};
use git2::{
    BlameOptions, DiffFindOptions, DiffFormat, DiffOptions, ObjectType, Oid, Repository, Tree,
};
use std::{
    ffi::OsStr,
    io::Write,
    os::unix::ffi::OsStrExt,
    path::{Component, Path},
};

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
fn entry(tree: &Tree<'_>, path: &Path) -> Result<Option<(Oid, i32)>> {
    match tree.get_path(path) {
        Ok(entry) => Ok(Some((entry.id(), entry.filemode()))),
        Err(e) if e.code() == git2::ErrorCode::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}
fn log_field(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).replace(['\t', '\r', '\n'], " ")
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
    query_with_authors(dir, q, |_, _| {})
}

/// 仅在完整日志行通过路径、分页和字节限制之后提供作者邮箱，原始日志仍为四列。
pub fn query_with_authors(
    dir: &Path,
    q: Query,
    mut on_author: impl FnMut(Oid, &str),
) -> Result<(Vec<u8>, bool)> {
    let repo = Repository::open_bare(dir)?;
    let mut out = Output::default();
    if q.action == "refs" {
        for (key, id) in opengit_git_storage::refs(&repo, false)? {
            writeln!(out, "{key} {id}")?;
        }
    } else {
        let id = Oid::from_str(q.rev)?;
        let commit = repo.find_commit(id)?;
        let root = commit.tree()?;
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
                let odb = repo.odb()?;
                for e in tree.iter() {
                    if out.0.len() > MAX {
                        break;
                    }
                    let kind = e.kind().ok_or_else(|| anyhow::anyhow!("object type"))?;
                    let size = if kind == ObjectType::Blob {
                        odb.read_header(e.id())?.0.to_string()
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
                // 连续提交只读一次路径条目。合并历史中遍历顺序可能改变，必须按提交 ID 核对。
                let mut parent_entry = None;
                for rev in walk {
                    if limit == 0 || out.0.len() > MAX {
                        break;
                    }
                    let rev = rev?;
                    if q.path.is_empty() && skip > 0 {
                        skip -= 1;
                        continue;
                    }
                    let c = repo.find_commit(rev)?;
                    if !q.path.is_empty() {
                        let key = Path::new(q.path);
                        let current = match parent_entry {
                            Some((parent, value)) if parent == rev => value,
                            _ => entry(&c.tree()?, key)?,
                        };
                        parent_entry = if c.parent_count() == 0 {
                            None
                        } else {
                            let parent = c.parent(0)?;
                            Some((parent.id(), entry(&parent.tree()?, key)?))
                        };
                        if current == parent_entry.and_then(|(_, value)| value) {
                            continue;
                        }
                    }
                    if skip > 0 {
                        skip -= 1;
                        continue;
                    }
                    limit -= 1;
                    let author = c.author();
                    writeln!(
                        out,
                        "{}\t{}\t{}\t{}",
                        c.id(),
                        log_field(author.name_bytes()),
                        author.when().seconds(),
                        log_field(c.summary_bytes().unwrap_or_default())
                    )?;
                    if out.0.len() <= MAX
                        && let Ok(email) = author.email()
                    {
                        on_author(c.id(), email);
                    }
                }
            }
            "diff" | "commit-diff" => {
                // 根提交与空树比较。指定基线必须是直接父提交，不能借此读取其他对象。
                let base = if q.action == "diff" {
                    Some(Oid::from_str(q.base)?)
                } else if q.base.is_empty() {
                    commit.parent_ids().next()
                } else {
                    let parent = Oid::from_str(q.base)?;
                    ensure!(commit.parent_ids().any(|id| id == parent), "not a parent");
                    Some(parent)
                };
                let base = base.map(|id| repo.find_commit(id)?.tree()).transpose()?;
                let mut opts = DiffOptions::new();
                if q.action == "commit-diff" {
                    opts.max_size(MAX as i64);
                }
                if !q.path.is_empty() {
                    opts.disable_pathspec_match(true).pathspec(q.path);
                }
                let mut diff =
                    repo.diff_tree_to_tree(base.as_ref(), Some(&root), Some(&mut opts))?;
                if q.action == "commit-diff" && base.is_some() {
                    diff.find_similar(Some(DiffFindOptions::new().renames(true)))?;
                }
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

pub fn archive(dir: &Path, rev: &str, format: &str, output: impl Write) -> Result<()> {
    let repo = Repository::open_bare(dir)?;
    let commit = repo.find_commit(Oid::from_str(rev)?)?;
    match format {
        "" | "tar" => {
            let mut tar = tar::Builder::new(output);
            walk(
                &repo,
                &commit.tree()?,
                Path::new(""),
                0,
                &mut |path, oid, mode| {
                    archive_name(path, mode)?;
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
        }
        "zip" => {
            let mut zip = ZipWriter::new(output);
            walk(
                &repo,
                &commit.tree()?,
                Path::new(""),
                0,
                &mut |path, oid, mode| {
                    let data = match mode {
                        0o040000 | 0o160000 => Vec::new(),
                        _ => repo.find_blob(oid)?.content().to_vec(),
                    };
                    zip.append(path, mode, &data)?;
                    Ok(true)
                },
            )?;
            zip.finish()?;
        }
        _ => anyhow::bail!("unsupported archive format"),
    }
    Ok(())
}

fn archive_name(path: &Path, mode: i32) -> Result<Vec<u8>> {
    ensure!(
        !path.is_absolute()
            && path
                .components()
                .all(|component| matches!(component, Component::Normal(_))),
        "unsafe archive path"
    );
    let mut name = path.as_os_str().as_bytes().to_vec();
    if matches!(mode, 0o040000 | 0o160000) && !name.ends_with(b"/") {
        name.push(b'/');
    }
    ensure!(
        !name.is_empty() && name.len() <= u16::MAX as usize,
        "archive path"
    );
    Ok(name)
}

struct ZipEntry {
    name: Vec<u8>,
    flags: u16,
    crc: u32,
    size: u32,
    offset: u32,
    mode: u32,
}

struct ZipWriter<W> {
    out: W,
    entries: Vec<ZipEntry>,
    offset: u64,
}

impl<W: Write> ZipWriter<W> {
    fn new(out: W) -> Self {
        Self {
            out,
            entries: Vec::new(),
            offset: 0,
        }
    }

    fn u16(&mut self, value: u16) -> Result<()> {
        self.out.write_all(&value.to_le_bytes())?;
        self.offset += 2;
        Ok(())
    }

    fn u32(&mut self, value: u32) -> Result<()> {
        self.out.write_all(&value.to_le_bytes())?;
        self.offset += 4;
        Ok(())
    }

    fn append(&mut self, path: &Path, mode: i32, data: &[u8]) -> Result<()> {
        let name = archive_name(path, mode)?;
        ensure!(
            self.entries.len() < u16::MAX as usize,
            "too many archive entries"
        );
        ensure!(
            data.len() <= u32::MAX as usize && self.offset <= u32::MAX as u64,
            "archive too large"
        );
        let size = data.len() as u32;
        // Git 允许非 UTF-8 路径，仅为有效的 UTF-8 名称声明 ZIP 语言编码位。
        let flags = if std::str::from_utf8(&name).is_ok() {
            1 << 11
        } else {
            0
        };
        let crc = crc32fast::hash(data);
        let offset = self.offset as u32;
        self.u32(0x0403_4b50)?;
        self.u16(20)?;
        self.u16(flags)?;
        self.u16(0)?;
        self.u16(0)?;
        self.u16(0)?;
        self.u32(crc)?;
        self.u32(size)?;
        self.u32(size)?;
        self.u16(name.len() as u16)?;
        self.u16(0)?;
        self.out.write_all(&name)?;
        self.offset += name.len() as u64;
        self.out.write_all(data)?;
        self.offset += data.len() as u64;
        let mode = match mode {
            0o040000 | 0o160000 => 0o040755,
            0o120000 => 0o120777,
            mode => mode as u32,
        };
        self.entries.push(ZipEntry {
            name,
            flags,
            crc,
            size,
            offset,
            mode,
        });
        Ok(())
    }

    fn finish(mut self) -> Result<()> {
        ensure!(
            self.entries.len() <= u16::MAX as usize,
            "too many archive entries"
        );
        let central_offset = self.offset;
        let entries = std::mem::take(&mut self.entries);
        let count = entries.len() as u16;
        for entry in entries {
            ensure!(self.offset <= u32::MAX as u64, "archive too large");
            self.u32(0x0201_4b50)?;
            self.u16((3 << 8) | 20)?; // Unix 权限和符号链接类型记录在外部属性中。
            self.u16(20)?;
            self.u16(entry.flags)?;
            self.u16(0)?;
            self.u16(0)?;
            self.u16(0)?;
            self.u32(entry.crc)?;
            self.u32(entry.size)?;
            self.u32(entry.size)?;
            self.u16(entry.name.len() as u16)?;
            self.u16(0)?;
            self.u16(0)?;
            self.u16(0)?;
            self.u16(0)?;
            self.u32(entry.mode << 16)?;
            self.u32(entry.offset)?;
            self.out.write_all(&entry.name)?;
            self.offset += entry.name.len() as u64;
        }
        let central_size = self.offset - central_offset;
        ensure!(
            central_size <= u32::MAX as u64 && central_offset <= u32::MAX as u64,
            "archive too large"
        );
        self.u32(0x0605_4b50)?;
        self.u16(0)?;
        self.u16(0)?;
        self.u16(count)?;
        self.u16(count)?;
        self.u32(central_size as u32)?;
        self.u32(central_offset as u32)?;
        self.u16(0)?;
        self.out.flush()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zip_directory_counts_and_utf8_names_round_trip() -> Result<()> {
        let mut bytes = Vec::new();
        let mut zip = ZipWriter::new(&mut bytes);
        zip.append(Path::new("docs"), 0o040000, b"")?;
        zip.append(Path::new("docs/说明.md"), 0o100644, b"contents")?;
        zip.finish()?;
        let end = &bytes[bytes.len() - 22..];
        assert_eq!(&end[8..12], &[2, 0, 2, 0]);
        let mut central = u32::from_le_bytes(end[16..20].try_into()?) as usize;
        for name in ["docs/", "docs/说明.md"] {
            let header = &bytes[central..];
            let local = u32::from_le_bytes(header[42..46].try_into()?) as usize;
            assert_eq!(&header[..4], b"PK\x01\x02");
            assert_eq!(&bytes[local..local + 4], b"PK\x03\x04");
            assert_eq!(&header[8..10], &bytes[local + 6..local + 8]);
            if !name.is_ascii() {
                assert_ne!(header[9] & 8, 0);
            }
            assert_eq!(&header[46..46 + name.len()], name.as_bytes());
            assert_eq!(&bytes[local + 30..local + 30 + name.len()], name.as_bytes());
            central += 46 + name.len();
        }
        assert_eq!(central, bytes.len() - 22);
        Ok(())
    }

    fn commit(repo: &Repository, parents: &[Oid], files: &[(&str, &[u8], i32)]) -> Result<Oid> {
        let mut tree = repo.treebuilder(None)?;
        for (name, data, mode) in files {
            tree.insert(*name, repo.blob(data)?, *mode)?;
        }
        let parents = parents
            .iter()
            .map(|id| repo.find_commit(*id))
            .collect::<Result<Vec<_>, _>>()?;
        let sig = git2::Signature::now("Alice", "alice@example.test")?;
        Ok(repo.commit(
            None,
            &sig,
            &sig,
            "Update\tfiles\n\nBody",
            &repo.find_tree(tree.write()?)?,
            &parents.iter().collect::<Vec<_>>(),
        )?)
    }

    fn patch<'a>(rev: &'a str, base: &'a str) -> Query<'a> {
        Query {
            action: "commit-diff",
            rev,
            base,
            path: "",
            skip: 0,
            limit: 50,
            text: "",
        }
    }

    #[test]
    fn patches_compare_root_and_each_merge_parent() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let repo = Repository::init_bare(dir.path())?;
        let left = ("a.txt", &b"left\n"[..], 0o100644);
        let right = ("b.txt", &b"right\n"[..], 0o100644);
        let root = commit(&repo, &[], &[])?;
        let one = commit(&repo, &[root], &[left])?;
        let two = commit(&repo, &[root], &[right])?;
        let merged = commit(&repo, &[one, two], &[left, right])?.to_string();
        let default = query(dir.path(), patch(&merged, ""))?;
        assert_eq!(
            default,
            query(dir.path(), patch(&merged, &one.to_string()))?
        );
        let first = String::from_utf8(default.0)?;
        assert!(first.contains("+right\n") && !first.contains("a.txt"));
        let second = query(dir.path(), patch(&merged, &two.to_string()))?;
        let second = String::from_utf8(second.0)?;
        assert!(second.contains("+left\n") && !second.contains("b.txt"));
        assert!(query(dir.path(), patch(&merged, &root.to_string())).is_err());
        assert_eq!(
            query(dir.path(), patch(&root.to_string(), ""))?,
            (vec![], false)
        );
        Ok(())
    }

    #[test]
    fn filtered_history_compares_each_commit_to_its_own_first_parent() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let repo = Repository::init_bare(dir.path())?;
        let a = ("a", &b"a"[..], 0o100644);
        let b = ("b", &b"b"[..], 0o100644);
        let root = commit(&repo, &[], &[])?;
        let left = commit(&repo, &[root], &[a])?;
        let right = commit(&repo, &[root], &[b])?;
        let tip = commit(&repo, &[left, right], &[a, b])?.to_string();
        for (path, expected) in [
            ("a", vec![left.to_string()]),
            ("b", vec![tip.clone(), right.to_string()]),
        ] {
            let (data, truncated) = query(
                dir.path(),
                Query {
                    action: "log",
                    path,
                    ..patch(&tip, "")
                },
            )?;
            assert!(!truncated);
            let log = String::from_utf8(data)?;
            let ids: Vec<_> = log.lines().map(|line| &line[..40]).collect();
            assert_eq!(ids, expected);
        }
        Ok(())
    }

    #[test]
    fn author_callback_follows_the_visible_history_page() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let repo = Repository::init_bare(dir.path())?;
        let old = ("src", &b"one"[..], 0o100644);
        let new = ("src", &b"two"[..], 0o100644);
        let initial = commit(&repo, &[], &[old])?;
        let skipped = commit(&repo, &[initial], &[new])?;
        let head = commit(&repo, &[skipped], &[new, ("docs", b"doc", 0o100644)])?;
        let mut authors = Vec::new();
        let (log, truncated) = query_with_authors(
            dir.path(),
            Query {
                action: "log",
                path: "src",
                skip: 1,
                limit: 1,
                ..patch(&head.to_string(), "")
            },
            |oid, email| authors.push((oid, email.to_owned())),
        )?;
        assert!(!truncated);
        assert_eq!(authors, vec![(initial, "alice@example.test".to_owned())]);
        let line = String::from_utf8(log)?;
        assert_eq!(line.lines().count(), 1);
        assert_eq!(line.split('\t').count(), 4);
        assert!(!line.contains('@'));
        Ok(())
    }

    #[test]
    fn history_includes_mode_changes_and_patches_detect_renames_and_binary_files() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let repo = Repository::init_bare(dir.path())?;
        let initial = commit(&repo, &[], &[("script", b"run\n", 0o100644)])?;
        let executable = commit(&repo, &[initial], &[("script", b"run\n", 0o100755)])?;
        let renamed = commit(
            &repo,
            &[executable],
            &[
                ("new name", b"run\n", 0o100755),
                ("raw", b"\0secret\0", 0o100644),
            ],
        )?;
        let history = |skip| {
            query(
                dir.path(),
                Query {
                    action: "log",
                    path: "script",
                    skip,
                    limit: 1,
                    ..patch(&renamed.to_string(), "")
                },
            )
        };
        let page = String::from_utf8(history(1)?.0)?;
        assert!(page.starts_with(&executable.to_string()));
        assert_eq!(page.split('\t').count(), 4);
        assert!(String::from_utf8(history(2)?.0)?.starts_with(&initial.to_string()));
        let mode = String::from_utf8(query(dir.path(), patch(&executable.to_string(), ""))?.0)?;
        assert!(mode.contains("old mode 100644\nnew mode 100755"));
        let diff = String::from_utf8(query(dir.path(), patch(&renamed.to_string(), ""))?.0)?;
        assert!(diff.contains("rename from script\nrename to new name"));
        assert!(diff.contains("Binary files") && !diff.contains("secret"));
        Ok(())
    }

    #[test]
    fn patch_output_is_bounded_and_path_filter_is_literal() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let repo = Repository::init_bare(dir.path())?;
        let data = vec![b'x'; MAX / 2 + 1];
        let rev = commit(
            &repo,
            &[],
            &[
                ("a*", b"literal\n", 0o100644),
                ("ab", &data, 0o100644),
                ("ac", &data, 0o100644),
            ],
        )?
        .to_string();
        let (data, truncated) = query(dir.path(), patch(&rev, ""))?;
        assert!(truncated && data.len() == MAX);
        let (literal, truncated) = query(
            dir.path(),
            Query {
                path: "a*",
                ..patch(&rev, "")
            },
        )?;
        assert!(!truncated);
        let text = String::from_utf8(literal)?;
        assert!(text.contains("+literal\n") && !text.contains("a/ab"));
        Ok(())
    }
}
