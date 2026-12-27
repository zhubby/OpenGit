// [INPUT]: 跳过展示摘要的可见仓库分页、已授权并按仓库 ID 去重的检索范围、Git 引用、发布记录和附件摘要
// [OUTPUT]: 跨仓代码、符号与统一资源搜索、版本比较、自动发布说明和来源信息
// [POS]: 代码与统一资源按仓复用默认分支持久索引，共用跨仓签名游标与 Git 回退预算并复核实时权限
// [PROTOCOL]: Update this header on change, then check AGENTS.md

#[path = "search_cursor.rs"]
mod search_cursor;
use search_cursor::SearchCursor;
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

pub(crate) fn resource_offset(
    c: &Ctx,
    request: &SearchResourcesRequest,
    fingerprint: &str,
) -> R<usize> {
    let key = &c.app.ok_or_else(denied)?.search_cursor_key;
    Ok(SearchCursor::Resources
        .resume(key, fingerprint, &request.cursor)?
        .0)
}

pub(crate) fn encode_resource_cursor(c: &Ctx, fingerprint: &str, offset: usize) -> R<String> {
    let key = &c.app.ok_or_else(denied)?.search_cursor_key;
    Ok(SearchCursor::Resources.issue(key, fingerprint, offset, ""))
}

pub(crate) fn visible_scope(c: &Ctx, repo_keys: &[String]) -> R<Vec<Repository>> {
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

pub(crate) fn search_fingerprint(
    c: &Ctx,
    visible: &[Repository],
    query: &str,
    revision: &str,
    path: &str,
    kinds: &[String],
) -> R<String> {
    let mut scope = Sha256::new();
    scope.update(encode(&(&c.user, query, revision, path, kinds))?);
    for repo in visible {
        let dir = git::path(c, repo);
        let reference = match git::resolve(&dir, revision) {
            Ok(oid) => oid,
            Err(error)
                if error
                    .downcast_ref::<Status>()
                    .is_some_and(|status| status.code() == tonic::Code::NotFound)
                    && (visible.len() != 1 || revision.is_empty() || revision == "HEAD") =>
            {
                "missing".to_owned()
            }
            Err(error) => return Err(error),
        };
        let rules = crate::path_rules::all_applicable(c, repo, "read")?;
        scope.update(encode(&(&repo.id, &reference, &rules))?);
    }
    Ok(hex::encode(scope.finalize()))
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
    structured: Option<crate::resource_search::SearchQuery>,
    index_lag: bool,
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
        let rules = crate::path_rules::all_applicable(c, repo, "read")?;
        // 只有无路径限制的字面量查询才能直接消费 SQL 偏移。其余仓库单独扫描 Git。
        if rules.is_empty()
            && self.structured.is_none()
            && git::current_oid(&dir, &format!("refs/heads/{}", repo.branch))? == oid
            && let Some((hits, truncated, total)) = crate::search_index::search_code_counted(
                c,
                repo,
                &oid,
                &self.request.query,
                &self.request.path,
                self.skip,
                self.max - self.result.hits.len(),
            )?
        {
            self.skip = self.skip.saturating_sub(total).max(0);
            self.result.hits.extend(
                hits.into_iter()
                    .filter(|hit| crate::path_rules::check_applicable(&rules, &hit.path).is_ok()),
            );
            self.result.truncated = truncated;
            return Ok(!truncated);
        }
        self.index_lag = true;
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
            if crate::path_rules::check_applicable(&rules, path).is_err() {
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
            let candidate = if self.structured.is_some() || query.len() < 3 {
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
                let matched = if let Some(terms) = &self.structured {
                    terms.matches(line)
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

pub(crate) fn search_code_page(
    c: &Ctx,
    request: &CodeSearch,
    visible: &[Repository],
    after: i64,
    max: usize,
) -> R<(SearchResults, bool)> {
    let mut search = Search {
        request,
        skip: after,
        max,
        bytes: MAX_SCAN,
        entries: 100_000,
        result: SearchResults::default(),
        structured: crate::resource_search::has_structured_query(&request.query)
            .then(|| crate::resource_search::parse_search_query(&request.query))
            .transpose()?,
        index_lag: false,
    };
    for repo in visible {
        if !search.scan(c, repo, visible.len() == 1)? {
            break;
        }
    }
    Ok((search.result, search.index_lag))
}

pub(crate) fn validate_search(request: &CodeSearch) -> R<()> {
    ensure!(
        (1..=512).contains(&request.query.len()) && !request.query.contains(['\0', '\n', '\r']),
        bad("query")
    );
    ensure!(
        request.repos.len() <= 200 && request.after >= 0 && request.cursor.len() <= 4096,
        bad("repository count, offset or cursor")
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
    c.require_any(&["search:read", "code:read"])?;
    validate_search(&request)?;
    ensure!(
        request.cursor.is_empty() || request.after == 0,
        bad("cursor cannot be combined with after")
    );
    let visible = visible_scope(c, &request.repos)?;
    let fingerprint = search_fingerprint(
        c,
        &visible,
        &request.query,
        &request.revision,
        &request.path,
        &[],
    )?;
    let key = &c.app.ok_or_else(denied)?.search_cursor_key;
    let after = if request.cursor.is_empty() {
        request.after
    } else {
        SearchCursor::Code
            .resume(key, &fingerprint, &request.cursor)?
            .0 as i64
    };
    let (mut result, _) =
        search_code_page(c, &request, &visible, after, limit(request.limit) as usize)?;
    result.next = after + result.hits.len() as i64;
    if result.truncated {
        result.next_cursor = SearchCursor::Code.issue(key, &fingerprint, result.next as usize, "");
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cursor_round_trip_binds_query_and_offset() -> R<()> {
        let root = tempfile::tempdir()?;
        let app = App::open(root.path())?;
        let db = Connection::local(&app.root)?;
        db.execute(
            "INSERT INTO principals(name,kind) VALUES('alice','user'),('bob','user')",
            [],
        )?;
        let mut c = Ctx {
            user: "alice".into(),
            cap: 5,
            app: Some(&app),
            ..auth(&db, &app.root, "")?
        };
        let repo = repos::create_repository(
            &c,
            NewRepo {
                name: "needle".into(),
                public: true,
                ..Default::default()
            },
        )?;
        let commit = crate::code::commit_files(
            &c,
            FileBatch {
                files: vec![FileChange {
                    repo: repo.id.clone(),
                    branch: repo.branch.clone(),
                    path: "src/test.rs".into(),
                    message: "seed".into(),
                    content: b"needle\nneedle again".to_vec(),
                    ..Default::default()
                }],
            },
        )?;
        // 单测直接调用领域方法，模拟事务提交后的意图日志清理。
        fs::remove_file(c.root.join("pending").join(&repo.id))?;
        let mut code = CodeSearch {
            query: "needle".into(),
            repos: vec![repo.id.clone()],
            limit: 1,
            ..Default::default()
        };
        let mut resources = SearchResourcesRequest {
            query: code.query.clone(),
            repos: code.repos.clone(),
            kinds: vec!["code".into()],
            limit: 1,
            ..Default::default()
        };
        code.cursor = search_code(&c, code.clone())?.next_cursor;
        resources.cursor = search_resources(&c, resources.clone())?.next_cursor;
        assert!(!code.cursor.is_empty() && !resources.cursor.is_empty());
        assert_eq!(search_code(&c, code.clone())?.hits[0].line, 2);
        assert_eq!(
            search_resources(&c, resources.clone())?.results[0].number,
            2
        );
        for changed in [
            CodeSearch {
                query: "other".into(),
                ..code.clone()
            },
            CodeSearch {
                revision: commit.oid,
                ..code.clone()
            },
            CodeSearch {
                path: "src".into(),
                ..code.clone()
            },
        ] {
            assert_eq!(
                status(search_code(&c, changed).unwrap_err()).code(),
                tonic::Code::Aborted
            );
        }
        assert_eq!(
            status(
                search_code(
                    &c,
                    CodeSearch {
                        after: 1,
                        ..code.clone()
                    }
                )
                .unwrap_err()
            )
            .code(),
            tonic::Code::InvalidArgument
        );
        assert_eq!(
            status(
                search_resources(
                    &c,
                    SearchResourcesRequest {
                        kinds: vec!["repository".into()],
                        ..resources.clone()
                    }
                )
                .unwrap_err()
            )
            .code(),
            tonic::Code::Aborted
        );
        c.user = "bob".into();
        assert_eq!(
            status(search_resources(&c, resources.clone()).unwrap_err()).code(),
            tonic::Code::Aborted
        );
        c.user = "alice".into();
        crate::path_rules::set_path_rule(
            &c,
            PathRule {
                repo: repo.id,
                pattern: "src/*".into(),
                action: "read".into(),
                effect: "deny".into(),
                ..Default::default()
            },
        )?;
        assert_eq!(
            status(search_code(&c, code).unwrap_err()).code(),
            tonic::Code::Aborted
        );
        assert_eq!(
            status(search_resources(&c, resources).unwrap_err()).code(),
            tonic::Code::Aborted
        );
        Ok(())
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

    #[test]
    fn anonymous_search_sees_public_repositories_only() -> R<()> {
        let root = tempfile::tempdir()?;
        let app = App::open(root.path())?;
        let db = Connection::local(&app.root)?;
        db.execute_batch("INSERT INTO principals(name,kind) VALUES('alice','user')")?;
        let alice = Ctx {
            user: "alice".into(),
            cap: 5,
            app: Some(&app),
            ..auth(&db, &app.root, "")?
        };
        let anonymous = Ctx {
            app: Some(&app),
            ..auth(&db, &app.root, "")?
        };
        let public = repos::create_repository(
            &alice,
            NewRepo {
                name: "public-search".into(),
                public: true,
                ..Default::default()
            },
        )?;
        let private = repos::create_repository(
            &alice,
            NewRepo {
                name: "private-search".into(),
                ..Default::default()
            },
        )?;
        for (repo, function, marker) in [
            (&public, "PublicSearchNeedle", "public-search-marker"),
            (&private, "PrivateSearchNeedle", "private-search-marker"),
        ] {
            crate::code::commit_files(
                &alice,
                FileBatch {
                    files: vec![FileChange {
                        repo: repo.id.clone(),
                        branch: "main".into(),
                        path: "src/search.rs".into(),
                        message: "seed visibility search".into(),
                        content: format!("pub fn {function}() {{}} // {marker}\n").into_bytes(),
                        ..Default::default()
                    }],
                },
            )?;
            fs::remove_file(alice.root.join("pending").join(&repo.id))?;
        }

        let code = search_code(
            &anonymous,
            CodeSearch {
                query: "public-search-marker".into(),
                ..Default::default()
            },
        )?;
        assert_eq!(code.hits.len(), 1);
        assert_eq!(code.hits[0].repo, "alice/public-search");

        let resources = search_resources(
            &anonymous,
            SearchResourcesRequest {
                query: "public-search-marker".into(),
                kinds: vec!["code".into()],
                ..Default::default()
            },
        )?;
        assert_eq!(resources.results.len(), 1);
        assert_eq!(resources.results[0].repo, "alice/public-search");

        let symbols = search_symbols(
            &anonymous,
            SearchSymbolsRequest {
                name: "PublicSearchNeedle".into(),
                ..Default::default()
            },
        )?;
        assert_eq!(symbols.symbols.len(), 1);
        assert_eq!(symbols.symbols[0].repo, "alice/public-search");

        crate::wiki::put_wiki_page(
            &alice,
            WikiEdit {
                repo: public.id.clone(),
                path: "visibility".into(),
                title: "Public Wiki Visibility".into(),
                body: "public-wiki-marker".into(),
                ..Default::default()
            },
        )?;
        crate::wiki::put_wiki_page(
            &alice,
            WikiEdit {
                repo: private.id.clone(),
                path: "visibility".into(),
                title: "Private Wiki Visibility".into(),
                body: "private-wiki-marker".into(),
                ..Default::default()
            },
        )?;
        crate::snippets::create_snippet(
            &alice,
            NewSnippet {
                repo: public.id.clone(),
                title: "Public Snippet Visibility".into(),
                files: vec![SnippetFile {
                    name: "public.txt".into(),
                    content: "public-snippet-marker".into(),
                }],
            },
        )?;
        crate::snippets::create_snippet(
            &alice,
            NewSnippet {
                repo: private.id.clone(),
                title: "Private Snippet Visibility".into(),
                files: vec![SnippetFile {
                    name: "private.txt".into(),
                    content: "private-snippet-marker".into(),
                }],
            },
        )?;
        for (query, kind, expected) in [
            ("public-wiki-marker", "wiki", "alice/public-search"),
            ("public-snippet-marker", "snippet", "alice/public-search"),
        ] {
            let results = search_resources(
                &anonymous,
                SearchResourcesRequest {
                    query: query.into(),
                    kinds: vec![kind.into()],
                    ..Default::default()
                },
            )?;
            assert_eq!(results.results.len(), 1);
            assert_eq!(results.results[0].repo, expected);
        }
        for (query, kind) in [
            ("private-wiki-marker", "wiki"),
            ("private-snippet-marker", "snippet"),
        ] {
            let results = search_resources(
                &anonymous,
                SearchResourcesRequest {
                    query: query.into(),
                    kinds: vec![kind.into()],
                    ..Default::default()
                },
            )?;
            assert!(results.results.is_empty());
        }

        let hidden = search_code(
            &anonymous,
            CodeSearch {
                query: "private-search-marker".into(),
                ..Default::default()
            },
        )?;
        assert!(hidden.hits.is_empty());
        let error = search_code(
            &anonymous,
            CodeSearch {
                query: "private-search-marker".into(),
                repos: vec![private.id],
                ..Default::default()
            },
        )
        .unwrap_err();
        assert_eq!(status(error).code(), tonic::Code::NotFound);
        let error = repos::update_repository(
            &anonymous,
            RepoPatch {
                repo: public.id,
                public: Some(false),
                version: public.version,
                ..Default::default()
            },
        )
        .unwrap_err();
        assert_eq!(status(error).code(), tonic::Code::PermissionDenied);
        Ok(())
    }
}
