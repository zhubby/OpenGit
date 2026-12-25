// [INPUT]: 当前会话可见仓库、统一资源查询条件和持久搜索文档
// [OUTPUT]: 跨仓资源结果、相关性分数、稳定排序及索引延迟状态
// [POS]: 每仓先核对默认分支 revision 和实时权限，再直接读取索引或回退旧资源读取路径
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{discovery::*, git, releases, repos, resource_search_knowledge, store::*};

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
    let query = parse_search_query(input)?;
    let haystack = haystack.to_ascii_lowercase();
    Ok(query.required.iter().all(|term| haystack.contains(term))
        && query.excluded.iter().all(|term| !haystack.contains(term)))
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
    let url = match kind {
        "issue" => format!("/repos/{repo_name}/issues/{number}"),
        "merge_request" => format!("/repos/{repo_name}/pulls/{number}"),
        "release" => format!("/repos/{repo_name}/releases/{oid}"),
        "wiki" => format!("/repos/{repo_name}/wiki/{path}"),
        "snippet" => format!("/repos/{repo_name}/snippets/{oid}"),
        _ => format!("/repos/{repo_name}"),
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
        ..Default::default()
    }
}

#[derive(Clone)]
struct IndexedResourceDocument {
    kind: String,
    number: i64,
    oid: String,
    title: String,
    summary: String,
}

/// Read repository, issue/MR and release documents from a ready index. The
/// source rows are checked against current metadata before the indexed result
/// is exposed, because metadata updates do not move a Git revision.
fn indexed_metadata_resources(
    c: &Ctx<'_>,
    repo: &Repository,
    revision: &str,
    kinds: &[String],
    query: &str,
) -> R<Option<Vec<SearchResource>>> {
    let documents = c.db.rows(
        "SELECT kind,number,oid,title,summary FROM search_documents
         WHERE repo=? AND revision=? AND kind IN ('repository','issue','merge_request','release')
         ORDER BY CASE kind
             WHEN 'repository' THEN 0
             WHEN 'issue' THEN 1
             WHEN 'merge_request' THEN 1
             ELSE 2
         END,
         CASE WHEN kind='release' THEN updated ELSE 0 END DESC,
         number,oid",
        params![repo.id, revision],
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
    let wants = |kind: &str| kinds.iter().any(|value| value == kind);
    let mut resources = Vec::new();

    if wants("repository") {
        let docs = documents.iter().filter(|doc| doc.kind == "repository");
        let docs = docs.collect::<Vec<_>>();
        let repo_name = format!("{}/{}", repo.owner, repo.name);
        if docs.len() != 1 || docs[0].title != repo_name || docs[0].summary != repo.description {
            return Ok(None);
        }
    }

    for kind in ["issue", "merge_request"] {
        if !wants(kind) {
            continue;
        }
        let expected = jsons::<Item, _>(
            c.db,
            "SELECT body FROM items WHERE repo=? ORDER BY number",
            [&repo.id],
        )?
        .into_iter()
        .filter(|item| {
            item.kind
                == if kind == "merge_request" {
                    "mr"
                } else {
                    "issue"
                }
        })
        .collect::<Vec<_>>();
        let indexed = documents
            .iter()
            .filter(|doc| doc.kind == kind)
            .collect::<Vec<_>>();
        if indexed.len() != expected.len()
            || expected.iter().any(|item| {
                indexed
                    .iter()
                    .find(|doc| doc.number == item.number)
                    .is_none_or(|doc| doc.title != item.title || doc.summary != item.body)
            })
        {
            return Ok(None);
        }
    }

    if wants("release") {
        let expected = jsons::<Release, _>(
            c.db,
            "SELECT body FROM releases WHERE repo=? ORDER BY tag",
            [&repo.id],
        )?
        .into_iter()
        .collect::<Vec<_>>();
        let indexed = documents
            .iter()
            .filter(|doc| doc.kind == "release")
            .collect::<Vec<_>>();
        if indexed.len() != expected.len()
            || expected.iter().any(|release| {
                indexed
                    .iter()
                    .find(|doc| doc.oid == release.tag)
                    .is_none_or(|doc| doc.title != release.name || doc.summary != release.body)
            })
        {
            return Ok(None);
        }
    }

    for doc in documents {
        let wanted = match doc.kind.as_str() {
            "repository" => wants("repository"),
            "issue" => wants("issue"),
            "merge_request" => wants("merge_request"),
            "release" => {
                wants("release")
                    && jsons::<Release, _>(
                        c.db,
                        "SELECT body FROM releases WHERE repo=? AND tag=?",
                        params![repo.id, doc.oid],
                    )?
                    .first()
                    .is_some_and(|release| !release.draft || repo.role >= 4)
            }
            _ => false,
        };
        if !wanted {
            continue;
        }
        let haystack = match doc.kind.as_str() {
            "repository" | "issue" | "merge_request" => {
                format!("{}\n{}", doc.title, doc.summary)
            }
            "release" => format!("{}\n{}\n{}", doc.oid, doc.title, doc.summary),
            _ => String::new(),
        };
        if matches_search_query(query, &haystack)? {
            resources.push(resource_from_index(
                repo,
                &doc.kind,
                doc.number,
                &doc.oid,
                "",
                &doc.title,
                &doc.summary,
            ));
        }
    }
    Ok(Some(resources))
}

fn legacy_metadata_resources(
    c: &Ctx<'_>,
    repo: &Repository,
    kinds: &[String],
    request_query: &str,
) -> R<(Vec<SearchResource>, bool)> {
    let repo_name = format!("{}/{}", repo.owner, repo.name);
    let mut resources = Vec::new();
    let mut fallback_partial = false;
    if kinds.iter().any(|kind| kind == "repository") {
        let haystack = format!("{repo_name} {}", repo.description).to_ascii_lowercase();
        if matches_search_query(request_query, &haystack)? {
            resources.push(SearchResource {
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
                query: String::new(),
                limit: 200,
                ..Default::default()
            },
        )?;
        fallback_partial = items.items.len() >= 200;
        for item in items
            .items
            .into_iter()
            .filter(|item| {
                (item.kind == "issue" && kinds.iter().any(|kind| kind == "issue"))
                    || (item.kind == "mr" && kinds.iter().any(|kind| kind == "merge_request"))
            })
            .filter(|item| {
                matches_search_query(request_query, &format!("{}\n{}", item.title, item.body))
                    .unwrap_or(false)
            })
        {
            let kind = if item.kind == "mr" {
                "merge_request"
            } else {
                "issue"
            };
            let segment = if item.kind == "mr" { "pulls" } else { "issues" };
            resources.push(SearchResource {
                kind: kind.into(),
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
            matches_search_query(
                request_query,
                &format!("{} {} {}", release.tag, release.name, release.body),
            )
            .unwrap_or(false)
        }) {
            resources.push(SearchResource {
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
    // list_items has a deliberate 200-row cap. Surface that boundary so the
    // caller never presents a partial legacy fallback as a complete search.
    let partial = kinds
        .iter()
        .any(|kind| kind == "issue" || kind == "merge_request")
        && fallback_partial;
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
    if kinds.iter().any(|kind| kind == "wiki" || kind == "snippet") {
        c.require("code:read")?;
    }
    let revision_fingerprint =
        revision_fingerprint_for_scope(c, &request.repos, &request.revision)?;
    let offset = resource_offset(&request, &revision_fingerprint)? as usize;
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
    // Rank metadata and knowledge documents before calculating the global
    // offset. Code keeps its established path/line pagination below, while
    // receiving the same score projection for clients that display it.
    all = rank_resources(all, &query);
    if kinds.iter().any(|kind| kind == "code") {
        let metadata_count = all.len();
        let code_needed = offset.saturating_add(max) >= metadata_count;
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
                index_lag,
                truncated,
                ..Default::default()
            });
        }
        let code_after = offset.saturating_sub(metadata_count);
        let mut code_hits = Vec::new();
        let mut code_truncated = false;
        let direct_code = visible.iter().all(|repo| {
            !crate::path_rules::has_rules(c, repo, "read").unwrap_or(true)
                && indexed_revision(c, repo, &request.revision)
                    .ok()
                    .flatten()
                    .is_some()
        });
        if direct_code {
            let mut remaining = code_after;
            for repo in &visible {
                let revision =
                    indexed_revision(c, repo, &request.revision)?.ok_or_else(|| stale())?;
                let Some((_, _, total)) = crate::search_index::search_code_counted(
                    c,
                    repo,
                    &revision,
                    &request.query,
                    &request.path,
                    0,
                    0,
                )?
                else {
                    return Err(stale());
                };
                let total = total.max(0) as usize;
                if remaining >= total {
                    remaining -= total;
                    continue;
                }
                let fetch = max + 1 - code_hits.len();
                let Some((hits, truncated, _)) = crate::search_index::search_code_counted(
                    c,
                    repo,
                    &revision,
                    &request.query,
                    &request.path,
                    remaining as i64,
                    fetch,
                )?
                else {
                    return Err(stale());
                };
                remaining = 0;
                code_truncated |= truncated;
                code_hits.extend(hits.into_iter().map(|hit| {
                    let mut resource = SearchResource {
                        kind: "code".into(),
                        repo: hit.repo,
                        path: hit.path,
                        number: hit.line,
                        snippet: hit.snippet,
                        summary: "code".into(),
                        oid: hit.oid,
                        score: 0.0,
                        ..Default::default()
                    };
                    resource.score = score_resource(&resource, &query);
                    resource
                }));
                if code_hits.len() >= max + 1 || code_truncated {
                    break;
                }
            }
        } else {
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
            index_lag |= visible.iter().any(|repo| {
                indexed_revision(c, repo, &request.revision)
                    .ok()
                    .flatten()
                    .is_none()
            });
            code_truncated = code.truncated;
            partial = code.incomplete;
            code_hits.extend(code.hits.into_iter().map(|hit| {
                let mut resource = SearchResource {
                    kind: "code".into(),
                    repo: hit.repo,
                    path: hit.path,
                    number: hit.line,
                    snippet: hit.snippet,
                    summary: "code".into(),
                    oid: hit.oid,
                    score: 0.0,
                    ..Default::default()
                };
                resource.score = score_resource(&resource, &query);
                resource
            }));
            index_lag |= visible.iter().any(|repo| {
                crate::path_rules::has_rules(c, repo, "read").unwrap_or(true)
                    || indexed_revision(c, repo, &request.revision)
                        .ok()
                        .flatten()
                        .is_none()
            });
        }
        all.extend(code_hits);
        let page = all
            .into_iter()
            // `code.after` already skipped the metadata prefix when the
            // cursor is past it. Skip only the prefix that remains in `all`.
            .skip(offset.min(metadata_count))
            .take(max + 1)
            .collect::<Vec<_>>();
        let truncated = page.len() > max || code_truncated;
        let mut page = page;
        page.truncate(max);
        return Ok(SearchResourcesResults {
            results: page,
            next_cursor: if truncated {
                encode_resource_cursor(&request, &revision_fingerprint, (offset + max) as i64)
            } else {
                String::new()
            },
            index_lag,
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
        index_lag,
        partial,
        truncated,
        ..Default::default()
    })
}

#[cfg(test)]
mod tests {
    include!("resource_search_tests.rs");
}
