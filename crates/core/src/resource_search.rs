// [INPUT]: 当前会话可见仓库、统一资源查询条件和持久搜索文档
// [OUTPUT]: 跨仓 repository、code、issue、merge_request、release 结果及索引延迟状态
// [POS]: 每仓先核对默认分支 revision 和实时权限，再直接读取索引或回退旧资源读取路径
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{discovery::*, git, releases, repos, store::*};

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

fn resource_from_index(
    repo: &Repository,
    kind: &str,
    number: i64,
    oid: &str,
    title: &str,
    summary: &str,
) -> SearchResource {
    let repo_name = format!("{}/{}", repo.owner, repo.name);
    let url = match kind {
        "issue" => format!("/repos/{repo_name}/issues/{number}"),
        "merge_request" => format!("/repos/{repo_name}/pulls/{number}"),
        "release" => format!("/repos/{repo_name}/releases/{oid}"),
        _ => format!("/repos/{repo_name}"),
    };
    SearchResource {
        kind: kind.to_owned(),
        repo: repo_name,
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
        if haystack.to_ascii_lowercase().contains(query) {
            resources.push(resource_from_index(
                repo,
                &doc.kind,
                doc.number,
                &doc.oid,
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
) -> R<Vec<SearchResource>> {
    let repo_name = format!("{}/{}", repo.owner, repo.name);
    let query = request_query.to_ascii_lowercase();
    let mut resources = Vec::new();
    if kinds.iter().any(|kind| kind == "repository") {
        let haystack = format!("{repo_name} {}", repo.description).to_ascii_lowercase();
        if haystack.contains(&query) {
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
                query: request_query.to_owned(),
                limit: 200,
                ..Default::default()
            },
        )?;
        for item in items.items.into_iter().filter(|item| {
            (item.kind == "issue" && kinds.iter().any(|kind| kind == "issue"))
                || (item.kind == "mr" && kinds.iter().any(|kind| kind == "merge_request"))
        }) {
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
            format!("{} {} {}", release.tag, release.name, release.body)
                .to_ascii_lowercase()
                .contains(&query)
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
    Ok(resources)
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
    let metadata_requested = kinds.iter().any(|kind| kind != "code");
    let mut index_lag = false;
    let mut all = Vec::new();
    for repo in &visible {
        if !metadata_requested {
            continue;
        }
        let indexed = indexed_revision(c, repo, &request.revision)?
            .and_then(|revision| {
                indexed_metadata_resources(c, repo, &revision, &kinds, &query).transpose()
            })
            .transpose()?;
        if let Some(resources) = indexed {
            all.extend(resources);
        } else {
            index_lag = true;
            all.extend(legacy_metadata_resources(c, repo, &kinds, &request.query)?);
        }
    }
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
        let mut partial = false;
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
                code_hits.extend(hits.into_iter().map(|hit| SearchResource {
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
            code_hits.extend(code.hits.into_iter().map(|hit| SearchResource {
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
        truncated,
        ..Default::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};
    use tempfile::TempDir;

    fn context<'a>(db: &'a Connection, root: &'a Path) -> Ctx<'a> {
        Ctx {
            db,
            root,
            user: String::new(),
            admin: false,
            scope: String::new(),
            permissions: Vec::new(),
            cap: 0,
            token: String::new(),
            service: false,
            resource: RefCell::new(String::new()),
            leases: RefCell::new(Vec::new()),
            journal: RefCell::new(String::new()),
            mail_queued: Cell::new(false),
            webhook_queued: Cell::new(false),
            app: None,
        }
    }

    fn fixture() -> R<(TempDir, Connection, Repository)> {
        let root = tempfile::tempdir()?;
        let mut db = Connection::local(root.path())?;
        crate::migrations::prepare(root.path(), &mut db, Some(id()))?;
        db.execute(
            "INSERT INTO principals(name,kind) VALUES('alice','user')",
            [],
        )?;
        let repo = Repository {
            id: "repo".into(),
            owner: "alice".into(),
            name: "demo".into(),
            branch: "main".into(),
            description: "searchable repository".into(),
            role: 1,
            ..Default::default()
        };
        db.execute(
            "INSERT INTO repos(id,owner,name,body) VALUES(?,?,?,?)",
            params![repo.id, repo.owner, repo.name, encode(&repo)?],
        )?;
        Ok((root, db, repo))
    }

    #[test]
    fn indexed_metadata_matches_current_rows_and_falls_back_when_stale() -> R<()> {
        let (root, db, repo) = fixture()?;
        let revision = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        let item = Item {
            repo: repo.id.clone(),
            number: 7,
            kind: "issue".into(),
            title: "Indexed title".into(),
            body: "Indexed body".into(),
            ..Default::default()
        };
        db.execute(
            "INSERT INTO items(repo,number,body) VALUES(?,?,?)",
            params![repo.id, item.number, encode(&item)?],
        )?;
        db.execute(
            "INSERT INTO search_documents(repo,revision,kind,path,number,oid,title,summary,content)
             VALUES(?,?, 'repository','',0,'',?,?,?)",
            params![
                repo.id,
                revision,
                format!("{}/{}", repo.owner, repo.name),
                repo.description,
                "repo"
            ],
        )?;
        db.execute(
            "INSERT INTO search_documents(repo,revision,kind,path,number,oid,title,summary,content)
             VALUES(?,?, 'issue','',?,?,?, ?,?)",
            params![
                repo.id,
                revision,
                item.number,
                "",
                item.title,
                item.body,
                "issue"
            ],
        )?;
        let c = context(&db, root.path());
        let kinds = vec!["repository".into(), "issue".into()];
        let resources = indexed_metadata_resources(&c, &repo, revision, &kinds, "indexed")?
            .expect("fresh index");
        assert_eq!(resources.len(), 1);
        assert_eq!(resources[0].kind, "issue");
        assert_eq!(resources[0].number, item.number);

        db.execute(
            "UPDATE items SET body=? WHERE repo=? AND number=?",
            params![
                encode(&Item {
                    title: "Changed title".into(),
                    ..item.clone()
                })?,
                repo.id,
                item.number
            ],
        )?;
        let c = context(&db, root.path());
        assert!(indexed_metadata_resources(&c, &repo, revision, &kinds, "indexed")?.is_none());
        Ok(())
    }
}
