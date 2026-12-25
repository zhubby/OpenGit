// [INPUT]: 跳过展示摘要的可见仓库分页、已授权并按仓库 ID 去重的检索范围、Git 引用、发布记录和附件摘要
// [OUTPUT]: 跨仓代码、符号与统一资源搜索、版本比较、自动发布说明和来源信息
// [POS]: 统一资源优先读取与默认分支对齐的持久索引，必要时扫描保护对象库并复核权限与可达性
// [PROTOCOL]: Update this header on change, then check AGENTS.md

#[path = "symbol_search.rs"]
mod symbol_search;
pub(crate) use crate::discovery_versions::{
    compare_versions, generate_release_notes, get_release_provenance,
};
pub(crate) use crate::resource_search::search_resources;
use crate::{git, repos, store::*};
use git2::{ObjectType, Oid, Repository as Bare, Tree};
pub(crate) use symbol_search::search_symbols;

use std::{
    collections::{HashMap, VecDeque},
    path::Path,
    sync::Mutex,
};

pub(crate) const MAX_HITS: usize = 200;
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

pub(crate) fn resource_fingerprint(
    request: &SearchResourcesRequest,
    revision_fingerprint: &str,
) -> String {
    hash(format!(
        "{}\x1f{}\x1f{}\x1f{}\x1f{}",
        request.query,
        request.kinds.join("\x1f"),
        request.repos.join("\x1f"),
        request.path,
        revision_fingerprint
    ))
}

pub(crate) fn resource_offset(
    request: &SearchResourcesRequest,
    revision_fingerprint: &str,
) -> R<i64> {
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

pub(crate) fn encode_resource_cursor(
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

fn visible_scope(c: &Ctx, repo_keys: &[String]) -> R<Vec<Repository>> {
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
    Ok(visible)
}

pub(crate) fn revision_fingerprint_for_scope(
    c: &Ctx,
    repo_keys: &[String],
    revision: &str,
) -> R<String> {
    let visible = visible_scope(c, repo_keys)?;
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

pub(crate) fn valid_path(path: &str) -> R<()> {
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
        } else if !crate::resource_search::has_structured_query(&self.request.query) {
            if let Some((hits, truncated, total)) = crate::search_index::search_code_counted(
                c,
                repo,
                &oid,
                &self.request.query,
                &self.request.path,
                self.skip,
                self.max,
            )? {
                if self.skip >= total {
                    self.skip -= total;
                    return Ok(true);
                }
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
            let candidate =
                if crate::resource_search::has_structured_query(query) || query.len() < 3 {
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
                let matched = if crate::resource_search::has_structured_query(query) {
                    crate::resource_search::matches_search_query(query, line)?
                } else {
                    line.contains(query)
                };
                if !matched {
                    continue;
                }
                let at = line.find(query).unwrap_or(0);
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
