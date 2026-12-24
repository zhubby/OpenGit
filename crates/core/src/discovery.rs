// [INPUT]: 跳过展示摘要的可见仓库分页、已授权并按仓库 ID 去重的检索范围、Git 引用、发布记录和附件摘要
// [OUTPUT]: 跨仓代码搜索、版本比较、自动发布说明和来源信息
// [POS]: 提交目录和文本三元组按不可变对象索引，检索保护对象库并复核权限与可达性
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{git, releases, repos, signatures, store::*};
use git2::{DiffOptions, ObjectType, Oid, Patch, Repository as Bare, Tree};
use std::{
    collections::{HashMap, VecDeque},
    path::Path,
    sync::Mutex,
};

const MAX_HITS: usize = 200;
const MAX_BLOB: usize = 2 * 1024 * 1024;
const MAX_SCAN: usize = 64 * 1024 * 1024;
const CURSOR_PREFIX: &str = "v2";

fn search_fingerprint(request: &CodeSearch, revision_fingerprint: &str) -> String {
    let repos = request.repos.join("\x1f");
    hash(format!(
        "{}\x1f{}\x1f{}\x1f{}",
        request.query, repos, request.path, revision_fingerprint
    ))
}

fn decode_cursor(request: &CodeSearch, revision_fingerprint: &str) -> R<i64> {
    if request.cursor.is_empty() {
        return Ok(request.after);
    }
    ensure!(
        request.after == 0,
        bad("cursor cannot be combined with after")
    );
    let mut parts = request.cursor.split('.');
    ensure!(
        parts.next() == Some(CURSOR_PREFIX),
        bad("invalid search cursor")
    );
    let fingerprint = parts.next().unwrap_or_default();
    let offset = parts.next().unwrap_or_default();
    ensure!(parts.next().is_none(), bad("invalid search cursor"));
    ensure!(
        fingerprint == search_fingerprint(request, revision_fingerprint),
        stale()
    );
    let offset = offset
        .parse::<i64>()
        .map_err(|_| bad("invalid search cursor"))?;
    ensure!(offset >= 0, bad("invalid search cursor"));
    Ok(offset)
}

fn encode_cursor(request: &CodeSearch, revision_fingerprint: &str, offset: i64) -> String {
    format!(
        "{CURSOR_PREFIX}.{}.{}",
        search_fingerprint(request, revision_fingerprint),
        offset
    )
}

fn resource_fingerprint(request: &SearchResourcesRequest, revision_fingerprint: &str) -> String {
    hash(format!(
        "{}\x1f{}\x1f{}\x1f{}\x1f{}",
        request.query,
        request.kinds.join("\x1f"),
        request.repos.join("\x1f"),
        request.path,
        revision_fingerprint
    ))
}

fn resource_offset(request: &SearchResourcesRequest, revision_fingerprint: &str) -> R<i64> {
    if request.cursor.is_empty() {
        return Ok(0);
    }
    let mut parts = request.cursor.split('.');
    ensure!(
        parts.next() == Some(CURSOR_PREFIX),
        bad("invalid resource cursor")
    );
    let fingerprint = resource_fingerprint(request, revision_fingerprint);
    ensure!(parts.next() == Some(fingerprint.as_str()), stale());
    let offset = parts
        .next()
        .unwrap_or_default()
        .parse::<i64>()
        .map_err(|_| bad("invalid resource cursor"))?;
    ensure!(
        parts.next().is_none() && offset >= 0,
        bad("invalid resource cursor")
    );
    Ok(offset)
}

fn encode_resource_cursor(
    request: &SearchResourcesRequest,
    revision_fingerprint: &str,
    offset: i64,
) -> String {
    format!(
        "{CURSOR_PREFIX}.{}.{}",
        resource_fingerprint(request, revision_fingerprint),
        offset
    )
}

fn revision_fingerprint_for_scope(c: &Ctx, repo_keys: &[String], revision: &str) -> R<String> {
    let mut visible = if repo_keys.is_empty() {
        let mut visible = Vec::new();
        let mut after = 0;
        loop {
            let page = repos::visible_repositories(
                c,
                Page {
                    after,
                    limit: 200,
                    ..Default::default()
                },
            )?;
            if page.repositories.is_empty() {
                break;
            }
            after = page
                .repositories
                .last()
                .map(|repo| repo.cursor)
                .unwrap_or(after);
            visible.extend(page.repositories);
        }
        visible
    } else {
        repo_keys
            .iter()
            .map(|key| c.repo(key, 1))
            .collect::<R<Vec<_>>>()?
    };
    visible.sort_by_key(|repo| repo.cursor);
    visible.dedup_by_key(|repo| repo.cursor);
    let single_repo = visible.len() == 1;
    let mut references = Vec::with_capacity(visible.len());
    for repo in visible {
        let dir = git::path(c, &repo);
        let reference = match git::resolve(&dir, revision) {
            Ok(oid) => oid,
            Err(error)
                if error
                    .downcast_ref::<Status>()
                    .is_some_and(|status| status.code() == tonic::Code::NotFound)
                    && !single_repo =>
            {
                "missing".to_owned()
            }
            Err(error) => return Err(error),
        };
        references.push(format!("{}:{}", repo.id, reference));
    }
    Ok(hash(references.join("\x1f")))
}

fn code_revision_fingerprint(c: &Ctx, request: &CodeSearch) -> R<String> {
    revision_fingerprint_for_scope(c, &request.repos, &request.revision)
}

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

// 用连续三个字节的指纹排除不可能命中的文件。碰撞仅增加候选，结果仍逐行精确匹配。
struct Trigrams(Box<[u64]>);

impl Trigrams {
    fn bits(text: &str, words: usize) -> impl Iterator<Item = (usize, u64)> {
        text.as_bytes().windows(3).map(move |bytes| {
            let key = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], 0]);
            // 乘法散列取高位，避免文件中大量相同的首字节挤到一起。
            let hash = key.wrapping_mul(0x9e37_79b9);
            let bit = (hash >> (u32::BITS - (words * 64).ilog2())) as usize;
            (bit / 64, 1_u64 << (bit % 64))
        })
    }

    fn build(text: &str) -> Self {
        // 每字节约四位，按整次幂分配，每个文件最多 8 KiB。
        let words = text.len().div_ceil(16).clamp(1, 1024).next_power_of_two();
        let mut bits = vec![0_u64; words].into_boxed_slice();
        for (word, mask) in Self::bits(text, words) {
            bits[word] |= mask;
        }
        Self(bits)
    }

    fn candidate(&self, query: &str) -> bool {
        Self::bits(query, self.0.len()).all(|(word, mask)| self.0[word] & mask != 0)
    }
}

// 全实例按 Git blob ID 复用索引。用独立的条目数上限约束小文件的元数据。
#[derive(Default)]
struct ContentIndex {
    filters: HashMap<Oid, Trigrams>,
    order: VecDeque<Oid>,
    words: usize,
}

impl ContentIndex {
    const MAX_WORDS: usize = 4 * 1024 * 1024 / size_of::<u64>();
    const MAX_FILES: usize = 8192;

    fn insert(&mut self, oid: Oid, filter: Trigrams) {
        // 同一对象可能由多个并发查询构建，只登记一次。
        if self.filters.contains_key(&oid) {
            return;
        }
        while self.words + filter.0.len() > Self::MAX_WORDS || self.order.len() >= Self::MAX_FILES {
            let oldest = self
                .order
                .pop_front()
                .expect("a single filter fits in the index");
            let removed = self
                .filters
                .remove(&oldest)
                .expect("queued blob has a filter");
            self.words -= removed.0.len();
        }
        self.words += filter.0.len();
        self.order.push_back(oid);
        self.filters.insert(oid, filter);
    }
}

// 每个实例至多保留八个目录快照。加锁范围不包括对象库 IO 和索引构建。
#[derive(Default)]
pub(crate) struct SearchIndex {
    snapshots: Mutex<VecDeque<(String, Oid, Arc<Snapshot>)>>,
    content: Mutex<ContentIndex>,
}
impl SearchIndex {
    fn snapshot(&self, id: &str, repo: &Bare, oid: Oid) -> R<Arc<Snapshot>> {
        if let Some((_, _, snapshot)) = self
            .snapshots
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
        let mut entries = self.snapshots.lock().map_err(|_| full())?;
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
    fn scan(&mut self, c: &Ctx, repo: &Repository, single_repo: bool) -> R<bool> {
        let _lease = c.app.ok_or_else(denied)?.upkeep.access(&repo.id)?;
        let dir = git::path(c, repo);
        let revision = &self.request.revision;
        let oid = match git::resolve(&dir, revision) {
            Ok(oid) => oid,
            Err(e)
                if e.downcast_ref::<Status>()
                    .is_some_and(|s| s.code() == tonic::Code::NotFound)
                    && (revision.is_empty() || revision == "HEAD" || !single_repo) =>
            {
                return Ok(true);
            }
            Err(e) => return Err(e),
        };
        if !single_repo || crate::path_rules::has_rules(c, repo, "read")? {
            // Path rules are evaluated per file. Keep the conservative tree
            // scan when a repository has scoped allow/deny rules.
        } else if let Some((hits, truncated)) = crate::search_index::search_code(
            c,
            repo,
            &oid,
            &self.request.query,
            &self.request.path,
            self.skip,
            self.max,
        )? {
            for hit in hits {
                if crate::path_rules::check(c, repo, &hit.path, "read").is_err() {
                    continue;
                }
                if self.result.hits.len() == self.max {
                    self.result.truncated = true;
                    return Ok(false);
                }
                self.result.hits.push(hit);
            }
            self.skip = 0;
            self.result.truncated = truncated;
            return Ok(!truncated);
        }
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
            if crate::path_rules::check(c, repo, path, "read").is_err() {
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
            // 命中缓存也消耗同样的扫描预算，确保冷、热查询的分页和 incomplete 一致。
            let query = &self.request.query;
            let candidate = if query.len() < 3 {
                Some(true)
            } else {
                index
                    .content
                    .lock()
                    .map_err(|_| full())?
                    .filters
                    .get(id)
                    .map(|filter| filter.candidate(query))
            };
            if candidate == Some(false) {
                continue;
            }
            let blob = bare.find_blob(*id)?;
            if blob.is_binary() {
                continue;
            }
            let Ok(text) = std::str::from_utf8(blob.content()) else {
                self.result.incomplete = true;
                continue;
            };
            if candidate.is_none() {
                let filter = Trigrams::build(text);
                index
                    .content
                    .lock()
                    .map_err(|_| full())?
                    .insert(*id, filter);
            }
            for (n, line) in text.lines().enumerate() {
                let Some(at) = line.find(query) else {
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

pub(crate) fn validate_search(request: &CodeSearch) -> R<()> {
    ensure!(
        (1..=512).contains(&request.query.len()) && !request.query.contains(['\0', '\n', '\r']),
        bad("query")
    );
    ensure!(
        request.repos.len() <= 200 && request.after >= 0,
        bad("repository count or offset")
    );
    ensure!(
        request.repos.iter().all(|key| !key.contains('\0'))
            && !request.revision.starts_with("refs/notes/"),
        bad("repository or revision")
    );
    git::validate_revision(&request.revision)?;
    valid_path(&request.path)
}

pub(crate) fn search_code(c: &Ctx, request: CodeSearch) -> R<SearchResults> {
    c.require("code:read")?;
    validate_search(&request)?;
    let mut request = request;
    if !request.repos.is_empty() {
        request.repos = request
            .repos
            .iter()
            .map(|key| c.repo(key, 1).map(|repo| repo.id))
            .collect::<R<Vec<_>>>()?;
        request.repos.sort_unstable();
        request.repos.dedup();
    }
    let revision_fingerprint = code_revision_fingerprint(c, &request)?;
    let after = decode_cursor(&request, &revision_fingerprint)?;
    let mut search = Search {
        request: &request,
        skip: after,
        max: limit(request.limit) as usize,
        bytes: MAX_SCAN,
        entries: 100_000,
        result: SearchResults::default(),
    };
    if request.repos.is_empty() {
        let mut cursor = 0;
        'pages: loop {
            let page = repos::visible_repositories(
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
                if !search.scan(c, &repo, false)? {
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
        let single_repo = repos.len() == 1;
        for repo in repos {
            if !search.scan(c, &repo, single_repo)? {
                break;
            }
        }
    }
    search.result.next = after + search.result.hits.len() as i64;
    if search.result.truncated {
        search.result.next_cursor =
            encode_cursor(&request, &revision_fingerprint, search.result.next);
    }
    Ok(search.result)
}

pub(crate) fn search_resources(
    c: &Ctx,
    mut request: SearchResourcesRequest,
) -> R<SearchResourcesResults> {
    ensure!(
        (1..=512).contains(&request.query.len()) && !request.query.contains(['\0', '\n', '\r']),
        bad("query")
    );
    ensure!(
        request.repos.len() <= 200
            && request
                .repos
                .iter()
                .all(|key| !key.contains(['\0', '\n', '\r']))
            && request.cursor.len() <= 4096,
        bad("repository count, cursor, or repository key")
    );
    ensure!(
        !request.revision.starts_with("refs/notes/"),
        bad("revision")
    );
    git::validate_revision(&request.revision)?;
    valid_path(&request.path)?;
    let max = limit(request.limit) as usize;
    let kinds = if request.kinds.is_empty() {
        vec!["repository".to_owned(), "code".to_owned()]
    } else {
        request
            .kinds
            .iter()
            .map(|kind| {
                let kind = kind.to_ascii_lowercase();
                if kind == "mr" {
                    "merge_request".to_owned()
                } else {
                    kind
                }
            })
            .collect::<Vec<_>>()
    };
    request.kinds = kinds.clone();
    ensure!(
        kinds.iter().all(|kind| matches!(
            kind.as_str(),
            "repository" | "code" | "issue" | "merge_request" | "release"
        )),
        bad("invalid search kind")
    );
    if kinds.iter().any(|kind| kind == "code") {
        c.require("code:read")?;
    }
    if kinds
        .iter()
        .any(|kind| kind == "issue" || kind == "merge_request")
    {
        c.require("issues:read")?;
    }
    if kinds.iter().any(|kind| kind == "release") {
        c.require("releases:read")?;
    }
    let revision_fingerprint =
        revision_fingerprint_for_scope(c, &request.repos, &request.revision)?;
    let offset = resource_offset(&request, &revision_fingerprint)? as usize;
    let query = request.query.to_ascii_lowercase();
    let mut visible = Vec::new();
    if request.repos.is_empty() {
        let mut after = 0;
        loop {
            let page = repos::visible_repositories(
                c,
                Page {
                    after,
                    limit: 200,
                    ..Default::default()
                },
            )?;
            if page.repositories.is_empty() {
                break;
            }
            after = page
                .repositories
                .last()
                .map(|repo| repo.cursor)
                .unwrap_or(after);
            visible.extend(page.repositories);
        }
    } else {
        visible = request
            .repos
            .iter()
            .map(|key| c.repo(key, 1))
            .collect::<R<Vec<_>>>()?;
        visible.sort_by_key(|repo| repo.cursor);
        visible.dedup_by_key(|repo| repo.cursor);
    }
    let mut all = Vec::new();
    for repo in visible {
        let repo_name = format!("{}/{}", repo.owner, repo.name);
        if kinds.iter().any(|kind| kind == "repository") {
            let haystack = format!("{repo_name} {}", repo.description).to_ascii_lowercase();
            if haystack.contains(&query) {
                all.push(SearchResource {
                    kind: "repository".into(),
                    repo: repo_name.clone(),
                    title: repo_name.clone(),
                    snippet: repo.description.clone(),
                    summary: repo.description.clone(),
                    url: format!("/repos/{}/{}", repo.owner, repo.name),
                    href: format!("/repos/{}/{}", repo.owner, repo.name),
                    score: 1.0,
                    ..Default::default()
                });
            }
        }
        if kinds
            .iter()
            .any(|kind| kind == "issue" || kind == "merge_request")
        {
            let items = crate::issues::list_items(
                c,
                Filter {
                    repo: repo.id.clone(),
                    query: request.query.clone(),
                    limit: 200,
                    ..Default::default()
                },
            )?;
            for item in items.items.into_iter().filter(|item| {
                (item.kind == "issue" && kinds.iter().any(|kind| kind == "issue"))
                    || (item.kind == "mr" && kinds.iter().any(|kind| kind == "merge_request"))
            }) {
                let segment = if item.kind == "mr" { "pulls" } else { "issues" };
                all.push(SearchResource {
                    kind: if item.kind == "mr" {
                        "merge_request".into()
                    } else {
                        item.kind.clone()
                    },
                    repo: repo_name.clone(),
                    number: item.number,
                    title: item.title.clone(),
                    snippet: item.body.chars().take(512).collect(),
                    summary: item.body.chars().take(512).collect(),
                    url: format!(
                        "/repos/{}/{}/{}/{}",
                        repo.owner, repo.name, segment, item.number
                    ),
                    href: format!(
                        "/repos/{}/{}/{}/{}",
                        repo.owner, repo.name, segment, item.number
                    ),
                    score: 1.0,
                    ..Default::default()
                });
            }
        }
        if kinds.iter().any(|kind| kind == "release") {
            for release in releases::list_releases(
                c,
                Repo {
                    repo: repo.id.clone(),
                },
            )?
            .releases
            .into_iter()
            .filter(|release| {
                format!("{} {} {}", release.tag, release.name, release.body)
                    .to_ascii_lowercase()
                    .contains(&query)
            }) {
                all.push(SearchResource {
                    kind: "release".into(),
                    repo: repo_name.clone(),
                    title: release.name.clone(),
                    snippet: release.body.chars().take(512).collect(),
                    summary: release.body.chars().take(512).collect(),
                    url: format!(
                        "/repos/{}/{}/releases/{}",
                        repo.owner, repo.name, release.tag
                    ),
                    href: format!(
                        "/repos/{}/{}/releases/{}",
                        repo.owner, repo.name, release.tag
                    ),
                    score: 1.0,
                    ..Default::default()
                });
            }
        }
    }
    if kinds.iter().any(|kind| kind == "code") {
        let metadata_count = all.len();
        let code_after = offset.saturating_sub(metadata_count);
        let code_needed = offset.saturating_add(max) > metadata_count;
        if !code_needed {
            let page = all
                .into_iter()
                .skip(offset)
                .take(max + 1)
                .collect::<Vec<_>>();
            let truncated = page.len() > max;
            let mut page = page;
            page.truncate(max);
            return Ok(SearchResourcesResults {
                results: page,
                next_cursor: if truncated {
                    encode_resource_cursor(&request, &revision_fingerprint, (offset + max) as i64)
                } else {
                    String::new()
                },
                truncated,
                ..Default::default()
            });
        }
        let code = search_code(
            c,
            CodeSearch {
                repos: request.repos.clone(),
                query: request.query.clone(),
                revision: request.revision.clone(),
                path: request.path.clone(),
                after: code_after as i64,
                limit: max as i64,
                ..Default::default()
            },
        )?;
        all.extend(code.hits.into_iter().map(|hit| SearchResource {
            kind: "code".into(),
            repo: hit.repo,
            path: hit.path,
            number: hit.line,
            snippet: hit.snippet,
            summary: "code".into(),
            oid: hit.oid,
            score: 1.0,
            ..Default::default()
        }));
        let partial = code.incomplete;
        let page = all
            .into_iter()
            // `code.after` already skipped the metadata prefix when the
            // cursor is past it. Skip only the prefix that remains in `all`.
            .skip(offset.min(metadata_count))
            .take(max + 1)
            .collect::<Vec<_>>();
        let truncated = page.len() > max || code.truncated;
        let mut page = page;
        page.truncate(max);
        return Ok(SearchResourcesResults {
            results: page,
            next_cursor: if truncated {
                encode_resource_cursor(&request, &revision_fingerprint, (offset + max) as i64)
            } else {
                String::new()
            },
            truncated,
            partial,
            ..Default::default()
        });
    }
    let page = all
        .into_iter()
        .skip(offset)
        .take(max + 1)
        .collect::<Vec<_>>();
    let truncated = page.len() > max;
    let mut page = page;
    page.truncate(max);
    Ok(SearchResourcesResults {
        results: page,
        next_cursor: if truncated {
            encode_resource_cursor(&request, &revision_fingerprint, (offset + max) as i64)
        } else {
            String::new()
        },
        truncated,
        ..Default::default()
    })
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
        !crate::path_rules::has_rules(c, &repo, "read")?,
        blocked("version comparison is unavailable while path rules are active")
    );
    crate::path_rules::guard_scope(c, &repo, &request.path, "read")?;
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
        if crate::path_rules::check(c, &repo, &path, "read").is_err() {
            continue;
        }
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
    ensure!(
        !crate::path_rules::has_rules(c, &repo, "read")?,
        blocked("release notes are unavailable while path rules are active")
    );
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
    ensure!(
        !crate::path_rules::has_rules(c, &repo, "read")?,
        blocked("release provenance is unavailable while path rules are active")
    );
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cursor_round_trip_binds_query_and_offset() {
        let request = CodeSearch {
            query: "needle".into(),
            revision: "main".into(),
            path: "src".into(),
            repos: vec!["alice/demo".into()],
            ..Default::default()
        };
        let cursor = encode_cursor(&request, "commit-a", 12);
        let continued = CodeSearch {
            cursor,
            ..request.clone()
        };
        assert_eq!(decode_cursor(&continued, "commit-a").unwrap(), 12);
        assert_eq!(
            decode_cursor(&continued, "commit-b")
                .unwrap_err()
                .downcast_ref::<Status>()
                .unwrap()
                .code(),
            tonic::Code::Aborted
        );
        let changed = CodeSearch {
            query: "other".into(),
            ..continued
        };
        assert_eq!(
            decode_cursor(&changed, "commit-a")
                .unwrap_err()
                .downcast_ref::<Status>()
                .unwrap()
                .code(),
            tonic::Code::Aborted
        );
    }

    #[test]
    fn trigram_filter_keeps_substrings() {
        let text = "OpenGit 支持跨仓代码搜索和中文路径";
        let filter = Trigrams::build(text);
        for query in ["Open", "Git", "支持", "代码搜索", "中文路径"] {
            assert!(filter.candidate(query), "query {query:?} was rejected");
        }
        // A filter may conservatively accept a missing query because of hash collisions.
        assert!(!filter.candidate("\0\0\0"));
    }

    #[test]
    fn content_index_remains_bounded() {
        let mut index = ContentIndex::default();
        for number in 0_u64..=ContentIndex::MAX_FILES as u64 {
            let mut bytes = [0_u8; 20];
            bytes[..8].copy_from_slice(&number.to_le_bytes());
            let oid = Oid::from_bytes(&bytes).expect("valid test object id");
            index.insert(oid, Trigrams::build(&"x".repeat(4096)));
        }
        assert!(index.order.len() <= ContentIndex::MAX_FILES);
        assert!(index.words <= ContentIndex::MAX_WORDS);
    }
}
