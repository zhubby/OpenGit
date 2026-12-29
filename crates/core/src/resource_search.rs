// [INPUT]: 当前会话可见仓库、统一资源查询条件和持久搜索文档
// [OUTPUT]: 含系统路径与发布创建页冲突转义的跨仓短链接、相关性分数、稳定分页、合并的覆盖缺口与索引延迟状态
// [POS]: 每仓核对默认分支与实时权限，按相同的字段、摘要和排序规则投影索引或回退结果
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{discovery::*, git, releases, resource_search_knowledge, store::*};
use std::fmt::Write;

#[derive(Clone, Debug, Default)]
pub(crate) struct SearchQuery {
    required: Vec<String>,
    excluded: Vec<String>,
}

pub(crate) fn parse_search_query(input: &str) -> R<SearchQuery> {
    let mut query = SearchQuery::default();
    let mut token = String::new();
    let mut quoted = false;
    let mut exclude = false;
    let flush = |query: &mut SearchQuery, token: &mut String, exclude: &mut bool| {
        if token.is_empty() {
            return;
        }
        if *exclude {
            query.excluded.push(std::mem::take(token));
        } else {
            query.required.push(std::mem::take(token));
        }
        *exclude = false;
    };
    for ch in input.chars() {
        match ch {
            '"' => quoted = !quoted,
            '-' if token.is_empty() && !quoted => exclude = true,
            ch if ch.is_whitespace() && !quoted => flush(&mut query, &mut token, &mut exclude),
            ch => token.push(ch.to_ascii_lowercase()),
        }
    }
    ensure!(!quoted, bad("unclosed search phrase"));
    flush(&mut query, &mut token, &mut exclude);
    ensure!(
        !query.required.is_empty(),
        bad("search query must include a term")
    );
    Ok(query)
}

pub(crate) fn matches_search_query(input: &str, haystack: &str) -> R<bool> {
    Ok(parse_search_query(input)?.matches(haystack))
}

impl SearchQuery {
    pub(crate) fn matches(&self, haystack: &str) -> bool {
        let haystack = haystack.to_ascii_lowercase();
        self.required.iter().all(|term| haystack.contains(term))
            && self.excluded.iter().all(|term| !haystack.contains(term))
    }
}

pub(crate) fn has_structured_query(input: &str) -> bool {
    input.contains('"')
        || input.split_whitespace().any(|term| term.starts_with('-'))
        || input.split_whitespace().count() > 1
}

/// Score one unified resource using the same field weights for indexed and
/// fallback results. Scores are deliberately bounded so metadata remains ahead
/// of code hits while code keeps its existing path/line pagination contract.
fn score_resource(resource: &SearchResource, query: &str) -> f64 {
    let required = parse_search_query(query)
        .map(|query| query.required)
        .unwrap_or_else(|_| vec![query.trim().to_ascii_lowercase()]);
    if required.is_empty() {
        return 0.0;
    }
    let title = resource.title.to_ascii_lowercase();
    let path = resource.path.to_ascii_lowercase();
    let summary = resource.summary.to_ascii_lowercase();
    let snippet = resource.snippet.to_ascii_lowercase();
    let oid = resource.oid.to_ascii_lowercase();

    required
        .iter()
        .map(|term| {
            if resource.kind == "code" {
                let mut score = 0.0;
                if snippet == *term {
                    score += 12.0;
                } else if snippet.contains(term) {
                    score += 10.0;
                }
                if path == *term {
                    score += 8.0;
                } else if path.starts_with(term) {
                    score += 6.0;
                } else if path.contains(term) {
                    score += 4.0;
                }
                score
            } else {
                let mut score = 0.0;
                if title == *term {
                    score += 100.0;
                } else if title.starts_with(term) {
                    score += 80.0;
                } else if title.contains(term) {
                    score += 60.0;
                }
                if oid == *term {
                    score += 55.0;
                } else if oid.starts_with(term) {
                    score += 35.0;
                } else if oid.contains(term) {
                    score += 20.0;
                }
                if path == *term {
                    score += 45.0;
                } else if path.starts_with(term) {
                    score += 30.0;
                } else if path.contains(term) {
                    score += 20.0;
                }
                if summary.contains(term) {
                    score += 20.0;
                }
                if snippet != summary && snippet.contains(term) {
                    score += 10.0;
                }
                score
            }
        })
        .sum()
}

fn rank_resources(mut resources: Vec<SearchResource>, query: &str) -> Vec<SearchResource> {
    for resource in &mut resources {
        resource.score = score_resource(resource, query);
    }
    resources.sort_by(|left, right| {
        right
            .score
            .partial_cmp(&left.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| left.kind.cmp(&right.kind))
            .then_with(|| left.repo.cmp(&right.repo))
            .then_with(|| left.path.cmp(&right.path))
            .then_with(|| left.number.cmp(&right.number))
            .then_with(|| left.oid.cmp(&right.oid))
            .then_with(|| left.title.cmp(&right.title))
    });
    resources
}

fn indexed_revision(c: &Ctx<'_>, repo: &Repository, requested: &str) -> R<Option<String>> {
    let current = match git::resolve(&git::path(c, repo), &format!("refs/heads/{}", repo.branch)) {
        Ok(revision) => revision,
        Err(_) => return Ok(None),
    };
    let selected = match git::resolve(&git::path(c, repo), requested) {
        Ok(revision) => revision,
        Err(_) => return Ok(None),
    };
    if selected != current || !crate::search_index::ready(c, repo, &current)? {
        return Ok(None);
    }
    Ok(Some(current))
}

// 路径已由 Git 或领域校验，保留目录分隔符，其他字节按 Web 的 encodeURIComponent 编码。
fn url_path(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for byte in path.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~!'()*/".contains(&byte) {
            out.push(byte as char);
        } else {
            write!(out, "%{byte:02X}").expect("writing to String");
        }
    }
    out
}

// 与 web/lib/resource-routes.ts 同步。只有仓库路径与系统前缀或具体页面冲突时才转义。
fn repository_url(repo: &str) -> String {
    let owner = repo.split('/').next().unwrap_or_default();
    if matches!(owner, "api" | "docs" | "users" | "orgs" | "repos")
        || matches!(
            repo,
            "new/import"
                | "organizations/new"
                | "admin/health"
                | "admin/mail"
                | "admin/projects"
                | "admin/organizations"
                | "account/preferences"
                | "account/security"
                | "account/ssh-keys"
                | "account/credentials"
                | "account/notifications"
                | "account/interface"
                | "account/audit"
                | "brand/opengit-logo.png"
                | "brand/opengit-logo.svg"
                | "brand/opengit-logo-64.png"
                | "brand/opengit-logo-128.png"
                | "licenses/react-bits.md"
        )
    {
        format!("/~{repo}")
    } else {
        format!("/{repo}")
    }
}

pub(crate) fn code_url(repo: &str, path: &str, commit: &str, line: i64) -> String {
    let base = repository_url(repo);
    format!("{base}/tree/{}?ref={commit}#L{line}", url_path(path))
}

pub(crate) fn resource_from_index(
    repo: &Repository,
    kind: &str,
    number: i64,
    oid: &str,
    path: &str,
    title: &str,
    summary: &str,
) -> SearchResource {
    let repo_name = format!("{}/{}", repo.owner, repo.name);
    let base = repository_url(&repo_name);
    let url = match kind {
        "issue" => format!("{base}/issues/{number}"),
        "merge_request" => format!("{base}/pulls/{number}"),
        // Git 引用不允许 ~，用它区分名为 new 的版本和发布创建页。
        "release" if oid == "new" => format!("{base}/releases/~new"),
        "release" => format!("{base}/releases/{}", url_path(oid)),
        "wiki" => format!("{base}/wiki/{}", url_path(path)),
        "snippet" => format!("{base}/snippets/{oid}"),
        _ => base,
    };
    SearchResource {
        kind: kind.to_owned(),
        repo: repo_name,
        path: if kind == "wiki" {
            path.to_owned()
        } else {
            String::new()
        },
        number,
        title: title.to_owned(),
        snippet: summary.chars().take(512).collect(),
        summary: summary.chars().take(512).collect(),
        oid: oid.to_owned(),
        url: url.clone(),
        href: url,
        score: 1.0,
    }
}

struct IndexedResourceDocument {
    kind: String,
    number: i64,
    oid: String,
    title: String,
    summary: String,
}

// 不论是否走索引都按字段换行，短语不能跨标题和正文的边界。
fn metadata_hit(
    repo: &Repository,
    query: &SearchQuery,
    kind: &str,
    number: i64,
    oid: &str,
    title: &str,
    summary: &str,
) -> Option<SearchResource> {
    let text = format!("{oid}\n{title}\n{summary}");
    query
        .matches(&text)
        .then(|| resource_from_index(repo, kind, number, oid, "", title, summary))
}

// 协作元数据更新不会移动 Git 引用。按编号和标签顺序逐项校验新鲜度并复用当前草稿状态。
fn indexed_metadata_resources(
    c: &Ctx<'_>,
    repo: &Repository,
    revision: &str,
    kinds: &[String],
    query: &str,
) -> R<Option<Vec<SearchResource>>> {
    let wants = |kind: &str| kinds.iter().any(|value| value == kind);
    let documents = c.db.rows(
        "SELECT kind,number,oid,title,summary FROM search_documents
         WHERE repo=? AND revision=?
           AND ((? AND kind='repository') OR (? AND kind='issue')
             OR (? AND kind='merge_request') OR (? AND kind='release'))
         ORDER BY kind,number,oid",
        params![
            repo.id,
            revision,
            wants("repository"),
            wants("issue"),
            wants("merge_request"),
            wants("release")
        ],
        |row| {
            Ok(IndexedResourceDocument {
                kind: row.get(0)?,
                number: row.get(1)?,
                oid: row.get(2)?,
                title: row.get(3)?,
                summary: row.get(4)?,
            })
        },
    )?;
    if wants("repository") {
        let mut docs = documents.iter().filter(|doc| doc.kind == "repository");
        let repo_name = format!("{}/{}", repo.owner, repo.name);
        if docs
            .next()
            .is_none_or(|doc| doc.title != repo_name || doc.summary != repo.description)
            || docs.next().is_some()
        {
            return Ok(None);
        }
    }

    if wants("issue") || wants("merge_request") {
        let items = jsons::<Item, _>(
            c.db,
            "SELECT body FROM items WHERE repo=? ORDER BY number",
            [&repo.id],
        )?;
        for (kind, source) in [("issue", "issue"), ("merge_request", "mr")] {
            if !wants(kind) {
                continue;
            }
            let current = items
                .iter()
                .filter(|item| item.kind == source)
                .map(|item| (item.number, &item.title, &item.body));
            let indexed = documents
                .iter()
                .filter(|doc| doc.kind == kind)
                .map(|doc| (doc.number, &doc.title, &doc.summary));
            if !current.eq(indexed) {
                return Ok(None);
            }
        }
    }

    let mut hidden_tags = std::collections::HashSet::new();
    if wants("release") {
        let releases = jsons::<Release, _>(
            c.db,
            "SELECT body FROM releases WHERE repo=? ORDER BY tag",
            [&repo.id],
        )?;
        let current = releases.iter().map(|r| (&r.tag, &r.name, &r.body));
        let indexed = documents
            .iter()
            .filter(|doc| doc.kind == "release")
            .map(|doc| (&doc.oid, &doc.title, &doc.summary));
        if !current.eq(indexed) {
            return Ok(None);
        }
        if repo.role < 4 {
            hidden_tags.extend(releases.into_iter().filter(|r| r.draft).map(|r| r.tag));
        }
    }
    let query = parse_search_query(query)?;
    Ok(Some(
        documents
            .into_iter()
            .filter(|doc| doc.kind != "release" || !hidden_tags.contains(&doc.oid))
            .filter_map(|doc| {
                metadata_hit(
                    repo,
                    &query,
                    &doc.kind,
                    doc.number,
                    &doc.oid,
                    &doc.title,
                    &doc.summary,
                )
            })
            .collect(),
    ))
}

fn legacy_metadata_resources(
    c: &Ctx<'_>,
    repo: &Repository,
    kinds: &[String],
    request_query: &str,
) -> R<(Vec<SearchResource>, bool)> {
    let wants = |kind: &str| kinds.iter().any(|value| value == kind);
    let query = parse_search_query(request_query)?;
    let mut resources = Vec::new();
    let mut partial = false;
    if wants("repository") {
        let repo_name = format!("{}/{}", repo.owner, repo.name);
        resources.extend(metadata_hit(
            repo,
            &query,
            "repository",
            0,
            "",
            &repo_name,
            &repo.description,
        ));
    }
    if wants("issue") || wants("merge_request") {
        let items = crate::issues::list_items(
            c,
            Filter {
                repo: repo.id.clone(),
                limit: 200,
                ..Default::default()
            },
        )?;
        // 旧接口最多返回 200 条，达到边界时提醒调用方可能还有未读文档。
        partial = items.items.len() >= 200;
        for item in items.items {
            let kind = match item.kind.as_str() {
                "issue" if wants("issue") => "issue",
                "mr" if wants("merge_request") => "merge_request",
                _ => continue,
            };
            resources.extend(metadata_hit(
                repo,
                &query,
                kind,
                item.number,
                "",
                &item.title,
                &item.body,
            ));
        }
    }
    if wants("release") {
        for release in releases::list_releases(
            c,
            Repo {
                repo: repo.id.clone(),
            },
        )?
        .releases
        {
            resources.extend(metadata_hit(
                repo,
                &query,
                "release",
                0,
                &release.tag,
                &release.name,
                &release.body,
            ));
        }
    }
    Ok((resources, partial))
}

pub(crate) fn search_resources(
    c: &Ctx,
    mut request: SearchResourcesRequest,
) -> R<SearchResourcesResults> {
    ensure!(
        (1..=512).contains(&request.query.len()) && !request.query.contains(['\0', '\n', '\r']),
        bad("query")
    );
    parse_search_query(&request.query)?;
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
            "repository" | "code" | "issue" | "merge_request" | "release" | "wiki" | "snippet"
        )),
        bad("invalid search kind")
    );
    if kinds.iter().any(|kind| kind == "code") {
        c.require_any(&["search:read", "code:read"])?;
    }
    if kinds
        .iter()
        .any(|kind| kind == "issue" || kind == "merge_request")
    {
        c.require_any(&["search:read", "issues:read"])?;
    }
    if kinds.iter().any(|kind| kind == "release") {
        c.require_any(&["search:read", "releases:read"])?;
    }
    if kinds.iter().any(|kind| kind == "wiki" || kind == "snippet") {
        c.require_any(&["search:read", "code:read"])?;
    }
    let visible = visible_scope(c, &request.repos)?;
    let fingerprint = search_fingerprint(
        c,
        &visible,
        &request.query,
        &request.revision,
        &request.path,
        &kinds,
    )?;
    let offset = resource_offset(c, &request, &fingerprint)?;
    let query = request.query.to_ascii_lowercase();
    let core_kinds = kinds
        .iter()
        .filter(|kind| {
            matches!(
                kind.as_str(),
                "repository" | "issue" | "merge_request" | "release"
            )
        })
        .cloned()
        .collect::<Vec<_>>();
    let knowledge_kinds = kinds
        .iter()
        .filter(|kind| matches!(kind.as_str(), "wiki" | "snippet"))
        .cloned()
        .collect::<Vec<_>>();
    let metadata_requested = !core_kinds.is_empty() || !knowledge_kinds.is_empty();
    let mut index_lag = false;
    let mut partial = false;
    let mut all = Vec::new();
    for repo in &visible {
        if !metadata_requested {
            continue;
        }
        let revision = indexed_revision(c, repo, &request.revision)?;
        if !core_kinds.is_empty() {
            let indexed = revision
                .as_deref()
                .map(|revision| indexed_metadata_resources(c, repo, revision, &core_kinds, &query));
            match indexed.transpose()? {
                Some(Some(resources)) => all.extend(resources),
                _ => {
                    index_lag = true;
                    let (resources, fallback_partial) =
                        legacy_metadata_resources(c, repo, &core_kinds, &request.query)?;
                    partial |= fallback_partial;
                    all.extend(resources);
                }
            }
        }
        if !knowledge_kinds.is_empty() {
            let indexed = revision.as_deref().map(|revision| {
                resource_search_knowledge::indexed_knowledge_resources(
                    c,
                    repo,
                    revision,
                    &knowledge_kinds,
                    &query,
                )
            });
            match indexed.transpose()? {
                Some(Some(resources)) => all.extend(resources),
                _ => {
                    index_lag = true;
                    all.extend(resource_search_knowledge::legacy_knowledge_resources(
                        c,
                        repo,
                        &knowledge_kinds,
                        &request.query,
                    )?);
                }
            }
        }
    }
    // 元数据和知识文档共用相关性排序。只把超出这段结果的偏移交给代码检索。
    let code_after = offset.saturating_sub(all.len());
    let mut page = rank_resources(all, &query)
        .into_iter()
        .skip(offset)
        .take(max + 1)
        .collect::<Vec<_>>();
    let mut truncated = page.len() > max;
    page.truncate(max);
    if !truncated && kinds.iter().any(|kind| kind == "code") {
        let code_request = CodeSearch {
            query: request.query.clone(),
            revision: request.revision.clone(),
            path: request.path.clone(),
            ..Default::default()
        };
        // 元数据恰好填满页面时仍需检查是否有下一条可读代码命中。
        let (code, lag) = search_code_page(
            c,
            &code_request,
            &visible,
            code_after as i64,
            max - page.len(),
        )?;
        partial |= code.incomplete;
        index_lag |= lag;
        truncated = code.truncated;
        page.extend(code.hits.into_iter().map(|hit| {
            let url = code_url(&hit.repo, &hit.path, &hit.oid, hit.line);
            let mut resource = SearchResource {
                url: url.clone(),
                href: url,
                kind: "code".into(),
                repo: hit.repo,
                path: hit.path,
                number: hit.line,
                snippet: hit.snippet,
                summary: "code".into(),
                oid: hit.oid,
                ..Default::default()
            };
            resource.score = score_resource(&resource, &query);
            resource
        }));
    }
    Ok(SearchResourcesResults {
        results: page,
        next_cursor: if truncated {
            encode_resource_cursor(c, &fingerprint, offset + max)?
        } else {
            String::new()
        },
        index_lag,
        partial,
        truncated,
    })
}

#[cfg(test)]
mod tests {
    include!("resource_search_tests.rs");
}
