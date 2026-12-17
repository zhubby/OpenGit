// [INPUT]: 已授权仓库、Git 引用、发布记录和附件摘要
// [OUTPUT]: 跨仓代码搜索、版本比较、自动发布说明和来源信息
// [POS]: 只缓存不可变提交的对象位置，每次读取复核仓库权限与引用可达性
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{git, releases, repos, signatures, store::*};
use git2::{DiffOptions, ObjectType, Oid, Patch, Repository as Bare, Tree};
use std::{collections::VecDeque, path::Path, sync::Mutex};

const MAX_HITS: usize = 200;
const MAX_BLOB: usize = 2 * 1024 * 1024;
const MAX_SCAN: usize = 64 * 1024 * 1024;

fn valid_path(path: &str) -> R<()> {
    if path.is_empty() {
        return Ok(());
    }
    ensure!(
        path.len() <= 4096
            && !path.contains(['\0', '\n', '\r'])
            && path
                .split('/')
                .all(|part| !matches!(part, "" | "." | "..") && !part.eq_ignore_ascii_case(".git")),
        bad("path")
    );
    Ok(())
}

#[derive(Default)]
struct Snapshot {
    files: Vec<(String, Oid)>,
    paths: usize,
    visited: usize,
    incomplete: bool,
}

impl Snapshot {
    fn visit(&mut self, repo: &Bare, tree: &Tree<'_>, prefix: &str, depth: usize) -> R<()> {
        if depth >= 128 {
            self.incomplete = true;
            return Ok(());
        }
        for entry in tree.iter() {
            if self.visited >= 20_000 || self.paths >= 1024 * 1024 {
                self.incomplete = true;
                break;
            }
            self.visited += 1;
            let Ok(name) = entry.name() else {
                self.incomplete = true;
                continue;
            };
            if name.len() + prefix.len() > 4096 {
                self.incomplete = true;
                continue;
            }
            let path = format!("{prefix}{name}");
            match entry.kind() {
                Some(ObjectType::Tree) => self.visit(
                    repo,
                    &repo.find_tree(entry.id())?,
                    &format!("{path}/"),
                    depth + 1,
                )?,
                Some(ObjectType::Blob) => {
                    self.paths += path.len();
                    self.files.push((path, entry.id()));
                }
                _ => (),
            }
        }
        Ok(())
    }
}

// 每个实例至多保留八个快照。加锁范围不包括对象库 IO。
#[derive(Default)]
pub(crate) struct SearchIndex(Mutex<VecDeque<(String, Oid, Arc<Snapshot>)>>);
impl SearchIndex {
    fn snapshot(&self, id: &str, repo: &Bare, oid: Oid) -> R<Arc<Snapshot>> {
        if let Some((_, _, snapshot)) = self
            .0
            .lock()
            .map_err(|_| full())?
            .iter()
            .find(|(r, v, _)| r == id && *v == oid)
        {
            return Ok(Arc::clone(snapshot));
        }
        let mut snapshot = Snapshot::default();
        snapshot.visit(repo, &repo.find_commit(oid)?.tree()?, "", 0)?;
        let snapshot = Arc::new(snapshot);
        let mut entries = self.0.lock().map_err(|_| full())?;
        entries.retain(|(r, _, _)| r != id);
        entries.push_front((id.to_owned(), oid, Arc::clone(&snapshot)));
        entries.truncate(8);
        Ok(snapshot)
    }
}

struct Search<'a> {
    request: &'a CodeSearch,
    skip: i64,
    max: usize,
    bytes: usize,
    entries: usize,
    result: SearchResults,
}

impl Search<'_> {
    fn scan(&mut self, c: &Ctx, repo: &Repository) -> R<bool> {
        let dir = git::path(c, repo);
        let revision = &self.request.revision;
        let oid = match git::resolve(&dir, revision) {
            Ok(oid) => oid,
            Err(e)
                if e.downcast_ref::<Status>()
                    .is_some_and(|s| s.code() == tonic::Code::NotFound)
                    && (revision.is_empty()
                        || revision == "HEAD"
                        || self.request.repos.len() != 1) =>
            {
                return Ok(true);
            }
            Err(e) => return Err(e),
        };
        let bare = Bare::open_bare(&dir)?;
        let index = &c
            .app
            .ok_or_else(|| blocked("missing application"))?
            .search_index;
        let snapshot = index.snapshot(&repo.id, &bare, oid.parse()?)?;
        self.result.incomplete |= snapshot.incomplete;
        self.entries = self.entries.saturating_sub(snapshot.visited);
        let odb = bare.odb()?;
        let name = format!("{}/{}", repo.owner, repo.name);
        for (path, id) in &snapshot.files {
            if !Path::new(path).starts_with(&self.request.path) {
                continue;
            }
            let size = odb.read_header(*id)?.0;
            if size > MAX_BLOB {
                self.result.incomplete = true;
                continue;
            }
            if size > self.bytes {
                self.result.incomplete = true;
                return Ok(false);
            }
            self.bytes -= size;
            let blob = bare.find_blob(*id)?;
            if blob.is_binary() {
                continue;
            }
            let Ok(text) = std::str::from_utf8(blob.content()) else {
                self.result.incomplete = true;
                continue;
            };
            for (n, line) in text.lines().enumerate() {
                let Some(at) = line.find(&self.request.query) else {
                    continue;
                };
                if self.skip > 0 {
                    self.skip -= 1;
                    continue;
                }
                if self.result.hits.len() == self.max {
                    self.result.truncated = true;
                    return Ok(false);
                }
                let start = line.floor_char_boundary(at.saturating_sub(256));
                let end = line.floor_char_boundary((start + 1024).min(line.len()));
                self.result.hits.push(SearchHit {
                    repo: name.clone(),
                    oid: oid.clone(),
                    line: n as i64 + 1,
                    path: path.clone(),
                    snippet: line[start..end].to_owned(),
                });
            }
        }
        if self.entries == 0 {
            self.result.incomplete = true;
            return Ok(false);
        }
        Ok(true)
    }
}

pub(crate) fn search_code(c: &Ctx, request: CodeSearch) -> R<SearchResults> {
    ensure!(
        (1..=512).contains(&request.query.len()) && !request.query.contains(['\0', '\n', '\r']),
        bad("query")
    );
    ensure!(
        request.repos.len() <= 200 && request.after >= 0,
        bad("repository count or offset")
    );
    valid_path(&request.path)?;
    let mut search = Search {
        request: &request,
        skip: request.after,
        max: limit(request.limit) as usize,
        bytes: MAX_SCAN,
        entries: 100_000,
        result: SearchResults::default(),
    };
    if request.repos.is_empty() {
        let mut cursor = 0;
        'pages: loop {
            let page = repos::list_repositories(
                c,
                Page {
                    after: cursor,
                    limit: 32,
                    ..Default::default()
                },
            )?;
            if page.repositories.is_empty() {
                break;
            }
            for repo in page.repositories {
                cursor = repo.cursor;
                if !search.scan(c, &repo)? {
                    break 'pages;
                }
            }
        }
    } else {
        let mut repos = request
            .repos
            .iter()
            .map(|key| c.repo(key, 1))
            .collect::<R<Vec<_>>>()?;
        repos.sort_by_key(|repo| repo.cursor);
        repos.dedup_by_key(|repo| repo.cursor);
        for repo in repos {
            if !search.scan(c, &repo)? {
                break;
            }
        }
    }
    search.result.next = request.after + search.result.hits.len() as i64;
    Ok(search.result)
}

fn entry(tree: &Tree<'_>, path: &str) -> R<Option<(Oid, i32)>> {
    match tree.get_path(Path::new(path)) {
        Ok(entry) => Ok(Some((entry.id(), entry.filemode()))),
        Err(e) if e.code() == git2::ErrorCode::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn commits(
    bare: &Bare,
    base: Option<Oid>,
    head: Oid,
    path: &str,
    mut skip: i64,
    max: usize,
) -> R<(Vec<VersionCommit>, bool)> {
    let mut walk = bare.revwalk()?;
    walk.push(head)?;
    if let Some(base) = base {
        walk.hide(base)?;
    }
    let mut commits = Vec::new();
    for id in walk {
        let commit = bare.find_commit(id?)?;
        if !path.is_empty() {
            let old = if commit.parent_count() == 0 {
                None
            } else {
                entry(&commit.parent(0)?.tree()?, path)?
            };
            if entry(&commit.tree()?, path)? == old {
                continue;
            }
        }
        if skip > 0 {
            skip -= 1;
            continue;
        }
        if commits.len() == max {
            return Ok((commits, true));
        }
        commits.push(VersionCommit {
            oid: commit.id().to_string(),
            author: commit
                .author()
                .name()
                .unwrap_or_default()
                .chars()
                .take(128)
                .collect(),
            summary: commit
                .summary()
                .ok()
                .flatten()
                .unwrap_or_default()
                .chars()
                .take(512)
                .collect(),
            created: commit.time().seconds(),
        });
    }
    Ok((commits, false))
}

pub(crate) fn compare_versions(c: &Ctx, request: VersionComparisonQuery) -> R<VersionComparison> {
    let repo = c.repo(&request.repo, 1)?;
    valid_path(&request.path)?;
    ensure!(
        request.after >= 0 && request.file_after >= 0,
        bad("negative offset")
    );
    let dir = git::path(c, &repo);
    let bare = Bare::open_bare(&dir)?;
    let base = (!request.base.is_empty())
        .then(|| git::resolve(&dir, &request.base))
        .transpose()?;
    let base_id = base.as_deref().map(Oid::from_str).transpose()?;
    let head = git::resolve(&dir, &request.head)?;
    let head_id = head.parse()?;
    let max = limit(request.limit) as usize;
    let (commits, truncated) = commits(&bare, base_id, head_id, &request.path, request.after, max)?;
    let old = base_id.map(|id| bare.find_commit(id)?.tree()).transpose()?;
    let new = bare.find_commit(head_id)?.tree()?;
    let mut options = DiffOptions::new();
    options.max_size(MAX_BLOB as i64);
    if !request.path.is_empty() {
        options.disable_pathspec_match(true).pathspec(&request.path);
    }
    let diff = bare.diff_tree_to_tree(old.as_ref(), Some(&new), Some(&mut options))?;
    let mut files = Vec::new();
    let mut files_truncated = false;
    for (index, delta) in diff.deltas().enumerate().skip(request.file_after as usize) {
        if files.len() == max {
            files_truncated = true;
            break;
        }
        let path = delta
            .new_file()
            .path()
            .or_else(|| delta.old_file().path())
            .ok_or_else(absent)?;
        let (_, additions, deletions) = Patch::from_diff(&diff, index)?
            .map(|p| p.line_stats())
            .transpose()?
            .unwrap_or_default();
        let path = path.to_string_lossy();
        ensure!(path.len() <= 4096, full());
        files.push(VersionFile {
            path: path.into_owned(),
            additions: additions as i64,
            deletions: deletions as i64,
        });
    }
    Ok(VersionComparison {
        base: base.unwrap_or_default(),
        head,
        next: request.after + commits.len() as i64,
        commits,
        truncated,
        next_file: request.file_after + files.len() as i64,
        files,
        files_truncated,
    })
}

fn target(dir: &Path, release: &Release) -> R<String> {
    let key = format!("refs/tags/{}", release.tag);
    if release.draft && git::current_oid(dir, &key)? == git::ZERO {
        return git::resolve(dir, &release.target);
    }
    let oid = git::resolve(dir, &key)?;
    if release.draft {
        ensure!(
            release.target.is_empty() || oid == git::resolve(dir, &release.target)?,
            blocked("release target differs from tag")
        );
    } else {
        ensure!(oid == release.oid, blocked("published tag changed"));
    }
    Ok(oid)
}

pub(crate) fn generate_release_notes(c: &Ctx, key: ReleaseKey) -> R<ReleaseNotes> {
    c.require("code:read")?;
    let repo = c.repo(&key.repo, 1)?;
    let current = releases::get_release(c, key)?;
    let dir = git::path(c, &repo);
    let oid = target(&dir, &current)?;
    let releases = releases::list_releases(
        c,
        Repo {
            repo: repo.id.clone(),
        },
    )?
    .releases;
    let mut candidates = releases
        .into_iter()
        .skip_while(|r| !current.draft && r.tag != current.tag);
    let previous = candidates.find(|r| !r.draft && r.tag != current.tag);
    let base = previous.as_ref().map(|r| target(&dir, r)).transpose()?;
    let (commits, truncated) = commits(
        &Bare::open_bare(&dir)?,
        base.as_deref().map(Oid::from_str).transpose()?,
        oid.parse()?,
        "",
        0,
        MAX_HITS,
    )?;
    let title = if current.name.is_empty() {
        &current.tag
    } else {
        &current.name
    };
    let mut body = format!("## {}\n\n", title.chars().take(256).collect::<String>());
    for commit in &commits {
        body.push_str(&format!("- {} {}\n", &commit.oid[..12], commit.summary));
    }
    if commits.is_empty() {
        body.push_str("- 无新增提交\n");
    }
    if truncated {
        body.push_str("\n仅列出前 200 个提交。\n");
    }
    Ok(ReleaseNotes {
        repo: format!("{}/{}", repo.owner, repo.name),
        tag: current.tag,
        previous: previous.map(|r| r.tag).unwrap_or_default(),
        target: oid,
        body,
        commits,
        truncated,
    })
}

pub(crate) fn get_release_provenance(c: &Ctx, key: ReleaseKey) -> R<ReleaseProvenance> {
    c.require("code:read")?;
    c.require("issues:read")?;
    let repo = c.repo(&key.repo, 1)?;
    let release = releases::get_release(c, key)?;
    ensure!(!release.draft, blocked("unpublished release"));
    let dir = git::path(c, &repo);
    let oid = target(&dir, &release)?;
    let verify = |revision| {
        signatures::verify_signature(
            c,
            CodeQuery {
                repo: repo.id.clone(),
                revision,
                ..Default::default()
            },
        )
    };
    let signature = verify(oid.clone())?;
    let tag_signature = verify(format!("refs/tags/{}", release.tag))?;
    let assets = releases::list_assets(
        c,
        ReleaseKey {
            repo: repo.id.clone(),
            tag: release.tag.clone(),
        },
    )?
    .assets;
    let checks: Vec<Check> = jsons(
        c.db,
        "SELECT body FROM checks WHERE repo=? AND oid=? ORDER BY name,issuer",
        params![repo.id, oid],
    )?;
    let verified = (signature.verified || tag_signature.verified)
        && checks.iter().all(|check| check.status == "success");
    let provenance = ReleaseProvenance {
        repo: format!("{}/{}", repo.owner, repo.name),
        tag: release.tag,
        oid,
        target: release.target,
        author: release.author,
        created: release.created,
        published: release.published,
        verified,
        tag_oid: tag_signature.oid.clone(),
        tag_signature: Some(tag_signature),
        signature: Some(signature),
        assets,
        checks,
    };
    ensure!(
        prost::Message::encoded_len(&provenance) <= 4 * 1024 * 1024,
        full()
    );
    Ok(provenance)
}
