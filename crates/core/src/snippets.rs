// [INPUT]: 用户完整令牌或仓库权限、片段标识与多文件文本
// [OUTPUT]: 私有或仓库共享片段、历史版本、检索摘要、仓库事件和搜索索引任务
// [POS]: 作用域随创建固定，所有版本共用当前授权，共享片段写入在同一事务中刷新搜索索引
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::*;
use std::collections::HashSet;

const MAX_BYTES: usize = 256 * 1024;

fn validate(title: &str, files: &[SnippetFile]) -> R<()> {
    ensure!(
        !title.trim().is_empty() && title.len() <= 512 && !title.chars().any(char::is_control),
        bad("snippet title")
    );
    ensure!((1..=16).contains(&files.len()), bad("snippet file count"));
    let mut names = HashSet::new();
    let mut total = 0;
    for file in files {
        let name = file.name.as_str();
        ensure!(
            (1..=255).contains(&name.len())
                && name.trim() == name
                && !matches!(name, "." | "..")
                && !name.contains(['/', '\\', ':'])
                && !name.chars().any(char::is_control)
                && names.insert(name.to_ascii_lowercase()),
            bad("invalid or duplicate snippet filename")
        );
        ensure!(!file.content.contains('\0'), bad("snippet must be text"));
        total += file.content.len();
        ensure!(total <= MAX_BYTES, full());
    }
    Ok(())
}

fn scope(c: &Ctx, repo: &str, role: i64) -> R<String> {
    if repo.is_empty() {
        c.unrestricted()?;
        Ok(String::new())
    } else {
        ensure!(!repo.contains('\0'), bad("repository"));
        Ok(c.repo(repo, role)?.id)
    }
}

fn validate_id(id: &str) -> R<()> {
    ensure!(
        id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()),
        bad("snippet id")
    );
    Ok(())
}

// 共用范围约束，避免历史和分页查询遗漏个人所有权检查。
const SCOPE: &str = "((?1='' AND s.repo IS NULL AND s.owner=?2) OR s.repo=?1)";
const SUMMARY: &str =
    "SELECT coalesce(s.repo,''),s.id,s.owner,s.created,v.title,v.version,v.editor,v.updated";
const CURRENT: &str =
    "FROM snippets s JOIN snippet_versions v ON v.snippet=s.id AND v.version=s.version";

fn summary(row: &Row) -> R<Snippet> {
    Ok(Snippet {
        repo: row.get(0)?,
        id: row.get(1)?,
        owner: row.get(2)?,
        created: row.get(3)?,
        title: row.get(4)?,
        version: row.get(5)?,
        editor: row.get(6)?,
        updated: row.get(7)?,
        files: Vec::new(),
    })
}

fn current_version(c: &Ctx, repo: &str, id: &str) -> R<i64> {
    validate_id(id)?;
    c.db.query_row(
        &format!("SELECT s.version FROM snippets s WHERE {SCOPE} AND s.id=?3"),
        params![repo, c.user, id],
        |row| row.get(0),
    )
}

fn with_files(row: &Row) -> R<Snippet> {
    let mut snippet = summary(row)?;
    snippet.files = decode(&row.get::<_, String>(8)?)?;
    Ok(snippet)
}

pub(crate) fn shared_versions(c: &Ctx, repo: &str, after: &str, version: i64) -> R<Vec<Snippet>> {
    list(
        c.db,
        &format!(
            "{SUMMARY},v.body FROM snippets s JOIN snippet_versions v ON v.snippet=s.id
        WHERE s.repo=?1 AND (s.id>?2 OR (s.id=?2 AND v.version>?3))
        ORDER BY s.id,v.version LIMIT 8"
        ),
        params![repo, after, version],
        with_files,
    )
}

fn read(c: &Ctx, repo: &str, id: &str, version: i64) -> R<Snippet> {
    validate_id(id)?;
    ensure!(version >= 0, bad("snippet version"));
    c.db.query_row(
        &format!(
            "{SUMMARY},v.body FROM snippets s JOIN snippet_versions v ON v.snippet=s.id
            WHERE {SCOPE} AND s.id=?3 AND v.version=coalesce(nullif(?4,0),s.version)"
        ),
        params![repo, c.user, id, version],
        with_files,
    )
}

fn record(c: &Ctx, snippet: Snippet, action: &str) -> R<Snippet> {
    validate(&snippet.title, &snippet.files)?;
    let body = encode(&snippet.files)?;
    crate::security::space(c.root, body.len() as u64)?;
    c.db.execute(
        "INSERT INTO snippet_versions(snippet,version,title,editor,updated,body)
         VALUES(?,?,?,?,?,?)",
        params![
            snippet.id,
            snippet.version,
            snippet.title,
            snippet.editor,
            snippet.updated,
            body
        ],
    )?;
    if !snippet.repo.is_empty() {
        let event_id = c.event(&snippet.repo, action, &snippet.id, 0)?;
        let repo = c.lookup(&snippet.repo)?;
        crate::platform_tasks::enqueue_current_search_index(c, &repo, event_id)?;
    }
    Ok(snippet)
}

pub(crate) fn create_snippet(c: &Ctx, input: NewSnippet) -> R<Snippet> {
    let repo = scope(c, &input.repo, 3)?;
    let id = id();
    let created = now();
    c.db.execute(
        "INSERT INTO snippets(id,repo,owner,version,created) VALUES(?,nullif(?,''),?,1,?)",
        params![id, repo, c.user, created],
    )?;
    record(
        c,
        Snippet {
            repo,
            id,
            owner: c.user.clone(),
            title: input.title,
            files: input.files,
            version: 1,
            editor: c.user.clone(),
            created,
            updated: created,
        },
        "snippet.created",
    )
}

pub(crate) fn get_snippet(c: &Ctx, input: SnippetKey) -> R<Snippet> {
    let repo = scope(c, &input.repo, 1)?;
    read(c, &repo, &input.id, input.version)
}

pub(crate) fn update_snippet(c: &Ctx, input: SnippetPatch) -> R<Snippet> {
    let repo = scope(c, &input.repo, 3)?;
    // 响应包含未修改的标题或文件。只写令牌不能通过局部更新读出原内容。
    if input.title.is_none() || input.files.is_empty() {
        c.require("code:read")?;
    }
    ensure!(
        input.title.is_some() || !input.files.is_empty(),
        bad("empty patch")
    );
    ensure!(
        (1..i64::MAX).contains(&input.version),
        bad("snippet version")
    );
    let mut snippet = read(c, &repo, &input.id, 0)?;
    ensure!(snippet.version == input.version, stale());
    if let Some(title) = input.title {
        snippet.title = title;
    }
    if !input.files.is_empty() {
        snippet.files = input.files;
    }
    ensure!(
        c.db.execute(
            "UPDATE snippets SET version=version+1 WHERE id=? AND version=?",
            params![snippet.id, snippet.version],
        )? == 1,
        stale()
    );
    snippet.version += 1;
    snippet.updated = now();
    snippet.editor.clone_from(&c.user);
    record(c, snippet, "snippet.updated")
}

pub(crate) fn delete_snippet(c: &Ctx, input: SnippetKey) -> R<Empty> {
    let repo = scope(c, &input.repo, 3)?;
    ensure!(input.version > 0, bad("snippet version"));
    ensure!(
        current_version(c, &repo, &input.id)? == input.version,
        stale()
    );
    ensure!(
        c.db.execute(
            "DELETE FROM snippets WHERE id=? AND version=?",
            params![input.id, input.version],
        )? == 1,
        stale()
    );
    if !repo.is_empty() {
        let event_id = c.event(&repo, "snippet.deleted", &input.id, 0)?;
        let repository = c.lookup(&repo)?;
        crate::platform_tasks::enqueue_current_search_index(c, &repository, event_id)?;
    }
    Ok(Empty {})
}

pub(crate) fn list_snippets(c: &Ctx, input: SnippetQuery) -> R<Snippets> {
    let repo = scope(c, &input.repo, 1)?;
    if !input.after.is_empty() {
        validate_id(&input.after)?;
    }
    ensure!(
        input.query.len() <= 512 && !input.query.contains('\0'),
        bad("snippet query")
    );
    // 匹配解码后的文件名与文本，避免 JSON 转义造成误报或漏报。
    let search = c.db.dialect(
        "instr(v.title,?4)>0 OR EXISTS(SELECT 1 FROM json_each(v.body) f
         WHERE instr(f.value->>'name',?4)>0 OR instr(f.value->>'content',?4)>0)",
        "strpos(v.title,?4)>0 OR EXISTS(SELECT 1 FROM jsonb_array_elements(v.body::jsonb) f
         WHERE strpos(f.value->>'name',?4)>0 OR strpos(f.value->>'content',?4)>0)",
    );
    Ok(Snippets {
        snippets: list(
            c.db,
            &format!(
                "{SUMMARY} {CURRENT} WHERE {SCOPE} AND s.id>?3
                AND (?4='' OR {search}) ORDER BY s.id LIMIT ?5"
            ),
            params![repo, c.user, input.after, input.query, limit(input.limit)],
            summary,
        )?,
    })
}

pub(crate) fn list_snippet_versions(c: &Ctx, input: SnippetHistory) -> R<Snippets> {
    let repo = scope(c, &input.repo, 1)?;
    ensure!(input.after >= 0, bad("snippet version"));
    current_version(c, &repo, &input.id)?;
    Ok(Snippets {
        snippets: list(
            c.db,
            &format!(
                "{SUMMARY} FROM snippets s JOIN snippet_versions v ON v.snippet=s.id
                WHERE {SCOPE} AND s.id=?3 AND v.version>?4 ORDER BY v.version LIMIT ?5"
            ),
            params![repo, c.user, input.id, input.after, limit(input.limit)],
            summary,
        )?,
    })
}
