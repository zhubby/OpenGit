// [INPUT]: 当前仓库的 Wiki 修订、共享片段版本和持久搜索文档
// [OUTPUT]: Wiki 与共享代码片段搜索结果，或要求调用方回退的滞后状态
// [POS]: 统一资源搜索的知识协作索引适配层，所有返回结果仍依赖调用方实时权限
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{resource_search::resource_from_index, search_index, store::*};

#[derive(Clone)]
struct IndexedKnowledgeDocument {
    kind: String,
    number: i64,
    oid: String,
    path: String,
    title: String,
    summary: String,
    content: String,
}

fn current_wiki(c: &Ctx<'_>, repo: &Repository) -> R<Vec<(String, i64, String, String)>> {
    c.db.rows(
        "SELECT w.path,w.version,w.title,w.body
         FROM wiki_revisions w
         WHERE w.repo=? AND w.action<>'deleted'
           AND NOT EXISTS(
             SELECT 1 FROM wiki_revisions newer
             WHERE newer.repo=w.repo AND newer.path=w.path AND newer.seq>w.seq
           )
         ORDER BY w.path",
        [&repo.id],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ))
        },
    )
}

fn current_snippets(c: &Ctx<'_>, repo: &Repository) -> R<Vec<(String, i64, String, String)>> {
    c.db.rows(
        "SELECT s.id,s.version,v.title,v.body
         FROM snippets s JOIN snippet_versions v
           ON v.snippet=s.id AND v.version=s.version
         WHERE s.repo=? ORDER BY s.id",
        [&repo.id],
        |row| {
            let id = row.get::<_, String>(0)?;
            let version = row.get::<_, i64>(1)?;
            let title = row.get::<_, String>(2)?;
            let body = row.get::<_, String>(3)?;
            let files: Vec<SnippetFile> = decode(&body)?;
            Ok((
                id,
                version,
                title.clone(),
                search_index::snippet_content(&title, &files),
            ))
        },
    )
}

pub(crate) fn indexed_knowledge_resources(
    c: &Ctx<'_>,
    repo: &Repository,
    revision: &str,
    kinds: &[String],
    query: &str,
) -> R<Option<Vec<SearchResource>>> {
    let documents = c.db.rows(
        "SELECT kind,number,oid,path,title,summary,content FROM search_documents
         WHERE repo=? AND revision=? AND kind IN ('wiki','snippet')
         ORDER BY CASE kind WHEN 'wiki' THEN 0 ELSE 1 END,path,number,oid",
        params![repo.id, revision],
        |row| {
            Ok(IndexedKnowledgeDocument {
                kind: row.get(0)?,
                number: row.get(1)?,
                oid: row.get(2)?,
                path: row.get(3)?,
                title: row.get(4)?,
                summary: row.get(5)?,
                content: row.get(6)?,
            })
        },
    )?;
    let wants = |kind: &str| kinds.iter().any(|value| value == kind);

    if wants("wiki") {
        let expected = current_wiki(c, repo)?;
        let indexed = documents
            .iter()
            .filter(|doc| doc.kind == "wiki")
            .collect::<Vec<_>>();
        if indexed.len() != expected.len()
            || expected.iter().any(|(path, version, title, body)| {
                indexed
                    .iter()
                    .find(|doc| doc.path == *path)
                    .is_none_or(|doc| {
                        let content = format!("{path}\n{title}\n{body}");
                        doc.number != *version || doc.title != *title || doc.content != content
                    })
            })
        {
            return Ok(None);
        }
    }
    if wants("snippet") {
        let expected = current_snippets(c, repo)?;
        let indexed = documents
            .iter()
            .filter(|doc| doc.kind == "snippet")
            .collect::<Vec<_>>();
        if indexed.len() != expected.len()
            || expected.iter().any(|(id, version, title, content)| {
                indexed.iter().find(|doc| doc.oid == *id).is_none_or(|doc| {
                    doc.number != *version || doc.title != *title || doc.content != *content
                })
            })
        {
            return Ok(None);
        }
    }

    let mut resources = Vec::new();
    for doc in documents {
        if !wants(&doc.kind) {
            continue;
        }
        if doc.content.to_ascii_lowercase().contains(query) {
            resources.push(resource_from_index(
                repo,
                &doc.kind,
                doc.number,
                &doc.oid,
                &doc.path,
                &doc.title,
                &doc.summary,
            ));
        }
    }
    Ok(Some(resources))
}

pub(crate) fn legacy_knowledge_resources(
    c: &Ctx<'_>,
    repo: &Repository,
    kinds: &[String],
    request_query: &str,
) -> R<Vec<SearchResource>> {
    let repo_name = format!("{}/{}", repo.owner, repo.name);
    let query = request_query.to_ascii_lowercase();
    let mut resources = Vec::new();
    if kinds.iter().any(|kind| kind == "wiki") {
        for (path, version, title, body) in current_wiki(c, repo)? {
            if format!("{path}\n{title}\n{body}")
                .to_ascii_lowercase()
                .contains(&query)
            {
                let url = format!("/repos/{repo_name}/wiki/{path}");
                resources.push(SearchResource {
                    kind: "wiki".into(),
                    repo: repo_name.clone(),
                    path: path.clone(),
                    number: version,
                    title,
                    snippet: body.chars().take(512).collect(),
                    summary: body.chars().take(512).collect(),
                    url: url.clone(),
                    href: url,
                    score: 1.0,
                    ..Default::default()
                });
            }
        }
    }
    if kinds.iter().any(|kind| kind == "snippet") {
        for (id, version, title, content) in current_snippets(c, repo)? {
            if content.to_ascii_lowercase().contains(&query) {
                let summary = content.chars().take(512).collect::<String>();
                resources.push(SearchResource {
                    kind: "snippet".into(),
                    repo: repo_name.clone(),
                    number: version,
                    title,
                    snippet: summary.clone(),
                    summary,
                    oid: id.clone(),
                    url: format!("/repos/{repo_name}/snippets/{id}"),
                    href: format!("/repos/{repo_name}/snippets/{id}"),
                    score: 1.0,
                    ..Default::default()
                });
            }
        }
    }
    Ok(resources)
}
