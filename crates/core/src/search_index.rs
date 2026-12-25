// [INPUT]: 可见仓库、目标提交和现有协作元数据
// [OUTPUT]: 按仓库与提交持久化的搜索文档、匹配总数和可查询的索引状态，含 Wiki、共享片段与代码符号
// [POS]: 增量搜索索引构建器。所有写入在平台任务事务内完成，查询仍复核权限
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{git, store::*};
use git2::{ObjectType, Repository as Bare, Tree};

const MAX_BLOB: usize = 2 * 1024 * 1024;
const MAX_FILES: usize = 1_000_000;
const MAX_LINE: usize = 16 * 1024;

fn insert_document(
    c: &Ctx<'_>,
    repo: &Repository,
    revision: &str,
    kind: &str,
    path: &str,
    number: i64,
    oid: &str,
    title: &str,
    summary: &str,
    content: &str,
    updated: i64,
) -> R<()> {
    c.db.execute(
        "INSERT INTO search_documents
         (repo,revision,kind,path,number,oid,title,summary,content,updated)
         VALUES(?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(repo,revision,kind,path,number,oid) DO UPDATE SET
         title=excluded.title,summary=excluded.summary,content=excluded.content,updated=excluded.updated",
        params![
            repo.id,
            revision,
            kind,
            path,
            number,
            oid,
            title,
            summary,
            content,
            updated,
        ],
    )?;
    Ok(())
}

#[derive(Default)]
struct Coverage {
    files: usize,
    symbols_partial: bool,
}

fn visit_tree(
    c: &Ctx<'_>,
    repo: &Repository,
    bare: &Bare,
    tree: &Tree<'_>,
    revision: &str,
    previous_revision: Option<&str>,
    prefix: &str,
    coverage: &mut Coverage,
) -> R<()> {
    for entry in tree.iter() {
        if coverage.files >= MAX_FILES {
            return Err(full().into());
        }
        let Ok(name) = entry.name() else {
            coverage.symbols_partial = true;
            continue;
        };
        let path = format!("{prefix}{name}");
        match entry.kind() {
            Some(ObjectType::Tree) => {
                visit_tree(
                    c,
                    repo,
                    bare,
                    &bare.find_tree(entry.id())?,
                    revision,
                    previous_revision,
                    &format!("{path}/"),
                    coverage,
                )?;
            }
            Some(ObjectType::Blob) => {
                coverage.files += 1;
                let supported = crate::search_symbols::language_for_path(&path).is_some();
                if bare.odb()?.read_header(entry.id())?.0 > MAX_BLOB {
                    coverage.symbols_partial |= supported;
                    continue;
                }
                let blob = bare.find_blob(entry.id())?;
                if blob.is_binary() || blob.content().contains(&0) {
                    coverage.symbols_partial |= supported;
                    continue;
                }
                let Ok(text) = std::str::from_utf8(blob.content()) else {
                    coverage.symbols_partial |= supported;
                    continue;
                };
                let oid = entry.id().to_string();
                crate::search_symbols::index_blob(
                    c,
                    repo,
                    revision,
                    previous_revision,
                    &path,
                    &oid,
                    text,
                )?;
                // 只取同一 blob 的一个源路径，重命名时同步文档标题。
                if let Some(previous) = previous_revision
                    && c.db.execute(
                        "INSERT INTO search_documents
                         (repo,revision,kind,path,number,oid,title,summary,content,updated)
                         SELECT repo,?3,kind,?4,number,oid,?4,summary,content,?6 FROM search_documents
                         WHERE repo=?1 AND revision=?2 AND kind='code' AND oid=?5
                           AND path=(SELECT MIN(path) FROM search_documents
                                     WHERE repo=?1 AND revision=?2 AND kind='code' AND oid=?5)",
                        params![repo.id, previous, revision, path, oid, now()],
                    )? > 0 {
                    continue;
                }
                for (index, line) in text.lines().enumerate() {
                    let line = line.chars().take(MAX_LINE).collect::<String>();
                    insert_document(
                        c,
                        repo,
                        revision,
                        "code",
                        &path,
                        index as i64 + 1,
                        &oid,
                        &path,
                        &format!("line {}", index + 1),
                        &line,
                        now(),
                    )?;
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn index_metadata(c: &Ctx<'_>, repo: &Repository, revision: &str) -> R<()> {
    let name = format!("{}/{}", repo.owner, repo.name);
    insert_document(
        c,
        repo,
        revision,
        "repository",
        "",
        0,
        "",
        &name,
        &repo.description,
        &format!("{name}\n{}", repo.description),
        now(),
    )?;
    for item in jsons::<Item, _>(
        c.db,
        "SELECT body FROM items WHERE repo=? ORDER BY number",
        [&repo.id],
    )? {
        insert_document(
            c,
            repo,
            revision,
            if item.kind == "mr" {
                "merge_request"
            } else {
                "issue"
            },
            "",
            item.number,
            "",
            &item.title,
            &item.body,
            &format!("{}\n{}\n{}", item.title, item.body, item.author),
            item.updated,
        )?;
    }
    for release in jsons::<Release, _>(
        c.db,
        "SELECT body FROM releases WHERE repo=? ORDER BY tag",
        [&repo.id],
    )? {
        insert_document(
            c,
            repo,
            revision,
            "release",
            "",
            0,
            &release.tag,
            &release.name,
            &release.body,
            &format!("{}\n{}\n{}", release.tag, release.name, release.body),
            release.published.max(release.created),
        )?;
    }
    index_wiki(c, repo, revision)?;
    index_shared_snippets(c, repo, revision)?;
    Ok(())
}

fn index_wiki(c: &Ctx<'_>, repo: &Repository, revision: &str) -> R<()> {
    let pages = c.db.rows(
        "SELECT w.path,w.version,w.title,w.body,w.updated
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
                row.get::<_, i64>(4)?,
            ))
        },
    )?;
    for (path, version, title, body, updated) in pages {
        let content = format!("{path}\n{title}\n{body}");
        insert_document(
            c, repo, revision, "wiki", &path, version, "", &title, &body, &content, updated,
        )?;
    }
    Ok(())
}

pub(crate) fn snippet_content(title: &str, files: &[SnippetFile]) -> String {
    let mut content = title.to_owned();
    for file in files {
        content.push('\n');
        content.push_str(&file.name);
        content.push('\n');
        content.push_str(&file.content);
    }
    content
}

fn index_shared_snippets(c: &Ctx<'_>, repo: &Repository, revision: &str) -> R<()> {
    let snippets = c.db.rows(
        "SELECT s.id,s.version,v.title,v.body,v.updated
         FROM snippets s JOIN snippet_versions v
           ON v.snippet=s.id AND v.version=s.version
         WHERE s.repo=? ORDER BY s.id",
        [&repo.id],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
            ))
        },
    )?;
    for (id, version, title, body, updated) in snippets {
        let files: Vec<SnippetFile> = decode(&body)?;
        let content = snippet_content(&title, &files);
        let summary = content.chars().take(512).collect::<String>();
        insert_document(
            c, repo, revision, "snippet", "", version, &id, &title, &summary, &content, updated,
        )?;
    }
    Ok(())
}

pub(crate) struct BuildStart {
    pub(crate) previous_revision: Option<String>,
}

pub(crate) fn begin(c: &Ctx<'_>, repo: &Repository, revision: &str) -> R<Option<BuildStart>> {
    ensure!(
        !revision.is_empty() && git::oid(revision),
        bad("index revision")
    );
    let dir = git::path(c, repo);
    let head = git::resolve(&dir, &format!("refs/heads/{}", repo.branch)).ok();
    if head.as_deref() != Some(revision) {
        return Ok(None);
    }
    let previous_revision = c
        .db
        .query_row(
            "SELECT revision FROM search_index_revisions WHERE repo=? AND state='ready' AND revision<>?",
            params![repo.id, revision],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    c.db.execute(
        "INSERT INTO search_index_revisions(repo,revision,state,indexed_at,updated,error)
         VALUES(?,?, 'building',0,?, '')
         ON CONFLICT(repo) DO UPDATE SET revision=excluded.revision,state='building',updated=excluded.updated,error='',
         symbols_ready=FALSE,symbols_partial=FALSE",
        params![repo.id, revision, now()],
    )?;
    c.db.execute(
        "DELETE FROM search_documents WHERE repo=? AND revision=?",
        params![repo.id, revision],
    )?;
    c.db.execute(
        "DELETE FROM search_symbols WHERE repo=? AND revision=?",
        params![repo.id, revision],
    )?;
    Ok(Some(BuildStart { previous_revision }))
}

pub(crate) fn build(
    c: &Ctx<'_>,
    repo: &Repository,
    revision: &str,
    previous_revision: Option<&str>,
) -> R<()> {
    ensure!(
        !revision.is_empty() && git::oid(revision),
        bad("index revision")
    );
    let dir = git::path(c, repo);
    let bare = Bare::open_bare(&dir)?;
    let commit = bare.find_commit(revision.parse()?)?;
    index_metadata(c, repo, revision)?;
    let mut coverage = Coverage::default();
    visit_tree(
        c,
        repo,
        &bare,
        &commit.tree()?,
        revision,
        previous_revision,
        "",
        &mut coverage,
    )?;
    let current: bool = c.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM search_index_revisions
         WHERE repo=? AND revision=? AND state='building')",
        params![repo.id, revision],
        |row| row.get(0),
    )?;
    ensure!(current, stale());
    c.db.execute(
        "DELETE FROM search_documents WHERE repo=? AND revision<>?",
        params![repo.id, revision],
    )?;
    c.db.execute(
        "DELETE FROM search_symbols WHERE repo=? AND revision<>?",
        params![repo.id, revision],
    )?;
    ensure!(
        c.db.execute(
            "UPDATE search_index_revisions SET state='ready',indexed_at=?,updated=?,error='',
         symbols_ready=TRUE,symbols_partial=? WHERE repo=? AND revision=? AND state='building'",
            params![now(), now(), coverage.symbols_partial, repo.id, revision],
        )? == 1,
        stale()
    );
    Ok(())
}

pub(crate) fn ready(c: &Ctx<'_>, repo: &Repository, revision: &str) -> R<bool> {
    Ok(c.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM search_index_revisions WHERE repo=? AND revision=? AND state='ready')",
        params![repo.id, revision],
        |row| row.get(0),
    )?)
}

pub(crate) fn mark_failed(c: &Ctx<'_>, repo: &str, revision: &str, error: &str) -> R<()> {
    let error = error.chars().take(512).collect::<String>();
    c.db.execute(
        "UPDATE search_index_revisions SET state='failed',updated=?,error=?
         WHERE repo=? AND revision=? AND state='building'",
        params![now(), error, repo, revision],
    )?;
    Ok(())
}

/// Query the persistent code index and include the total matching row count.
/// The total lets a cross-repository caller consume a global offset even when
/// an earlier repository contains fewer matches than that offset.
pub(crate) fn search_code_counted(
    c: &Ctx<'_>,
    repo: &Repository,
    revision: &str,
    query: &str,
    path: &str,
    after: i64,
    max: usize,
) -> R<Option<(Vec<SearchHit>, bool, i64)>> {
    if !ready(c, repo, revision)? {
        return Ok(None);
    }
    let contains =
        c.db.dialect("instr(content, ?) > 0", "POSITION(? IN content) > 0");
    let path_filter = c.db.dialect(
        "(?='' OR path=? OR substr(path,1,?)=?)",
        "(?='' OR path=? OR substr(path,1,?::integer)=?)",
    );
    let total: i64 = c.db.query_row(
        &format!(
            "SELECT COUNT(*) FROM search_documents
             WHERE repo=? AND revision=? AND kind='code'
             AND {contains}
             AND {path_filter}"
        ),
        params![
            repo.id,
            revision,
            query,
            path,
            path,
            (path.chars().count() + 1) as i64,
            format!("{path}/"),
        ],
        |row| row.get(0),
    )?;
    let rows = c.db.rows(
        &format!(
            "SELECT path,number,content FROM search_documents
         WHERE repo=? AND revision=? AND kind='code'
         AND {contains}
         AND {path_filter}
         ORDER BY path,number,oid LIMIT ? OFFSET ?"
        ),
        params![
            repo.id,
            revision,
            query,
            path,
            path,
            (path.chars().count() + 1) as i64,
            format!("{path}/"),
            (max + 1) as i64,
            after,
        ],
        |row| {
            Ok(SearchHit {
                repo: format!("{}/{}", repo.owner, repo.name),
                path: row.get(0)?,
                line: row.get(1)?,
                snippet: row.get(2)?,
                oid: revision.to_owned(),
            })
        },
    )?;
    let truncated = rows.len() > max;
    Ok(Some((
        rows.into_iter().take(max).collect(),
        truncated,
        total,
    )))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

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

    fn fixture() -> R<(tempfile::TempDir, Connection, Repository)> {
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
            ..Default::default()
        };
        db.execute(
            "INSERT INTO repos(id,owner,name,body) VALUES(?,?,?,?)",
            params![repo.id, repo.owner, repo.name, encode(&repo)?],
        )?;
        Ok((root, db, repo))
    }

    #[test]
    fn persistent_query_keeps_literal_and_path_semantics() -> R<()> {
        let (root, db, repo) = fixture()?;
        let revision = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        db.execute(
            "INSERT INTO search_index_revisions(repo,revision,state,updated) VALUES(?,?, 'ready',?)",
            params![repo.id, revision, now()],
        )?;
        for (path, line, content) in [
            ("src/main.rs", 1_i64, "literal % and _"),
            ("src2/main.rs", 1_i64, "literal % and _"),
            ("src/other.rs", 2_i64, "LITERAL % and _"),
        ] {
            db.execute(
                "INSERT INTO search_documents(repo,revision,kind,path,number,oid,content)
                 VALUES(?,?, 'code',?,?,?,?)",
                params![repo.id, revision, path, line, "blob", content],
            )?;
        }
        let c = context(&db, root.path());
        let hits = search_code_counted(&c, &repo, revision, "literal %", "src", 0, 50)?
            .expect("ready index")
            .0;
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].path, "src/main.rs");
        assert_eq!(hits[0].oid, revision);
        let (_, _, total) = search_code_counted(&c, &repo, revision, "literal %", "src", 0, 50)?
            .expect("ready index");
        assert_eq!(total, 1);
        Ok(())
    }

    #[test]
    fn metadata_builder_indexes_current_wiki_and_shared_snippets_only() -> R<()> {
        let (root, db, repo) = fixture()?;
        let revision = "cccccccccccccccccccccccccccccccccccccccc";
        db.execute(
            "INSERT INTO wiki_revisions(repo,path,version,seq,title,body,author,updated,action,source_version)
             VALUES(?,?,?,?,?,?,?,?,?,?)",
            params![
                repo.id,
                "guide/start",
                1_i64,
                1_i64,
                "Getting started",
                "Wiki needle",
                "alice",
                now(),
                "created",
                0_i64
            ],
        )?;
        db.execute(
            "INSERT INTO wiki_revisions(repo,path,version,seq,title,body,author,updated,action,source_version)
             VALUES(?,?,?,?,?,?,?,?,?,?)",
            params![
                repo.id,
                "guide/removed",
                1_i64,
                2_i64,
                "Removed",
                "Hidden",
                "alice",
                now(),
                "created",
                0_i64
            ],
        )?;
        db.execute(
            "INSERT INTO wiki_revisions(repo,path,version,seq,title,body,author,updated,action,source_version)
             VALUES(?,?,?,?,?,?,?,?,?,?)",
            params![
                repo.id,
                "guide/removed",
                2_i64,
                3_i64,
                "Removed",
                "",
                "alice",
                now(),
                "deleted",
                0_i64
            ],
        )?;
        let files = vec![SnippetFile {
            name: "main.rs".into(),
            content: "fn needle() {}".into(),
        }];
        let shared_id = "0123456789abcdef0123456789abcdef";
        let private_id = "fedcba9876543210fedcba9876543210";
        for (id, shared) in [(shared_id, true), (private_id, false)] {
            db.execute(
                "INSERT INTO snippets(id,repo,owner,version,created) VALUES(?,nullif(?,''),?,?,?)",
                params![
                    id,
                    if shared { repo.id.as_str() } else { "" },
                    "alice",
                    1_i64,
                    now()
                ],
            )?;
            db.execute(
                "INSERT INTO snippet_versions(snippet,version,title,editor,updated,body)
                 VALUES(?,?,?,?,?,?)",
                params![id, 1_i64, "Shared helper", "alice", now(), encode(&files)?],
            )?;
        }
        let c = context(&db, root.path());
        index_metadata(&c, &repo, revision)?;
        let rows = c.db.rows(
            "SELECT kind,path,number,oid,content FROM search_documents
             WHERE repo=? AND revision=? AND kind IN ('wiki','snippet')
             ORDER BY kind,path,oid",
            params![repo.id, revision],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                ))
            },
        )?;
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].0, "snippet");
        assert_eq!(rows[0].3, shared_id);
        assert!(rows[0].4.contains("main.rs"));
        assert_eq!(rows[1].0, "wiki");
        assert_eq!(rows[1].1, "guide/start");
        assert_eq!(rows[1].2, 1);
        assert!(rows[1].4.contains("Getting started"));
        Ok(())
    }

    #[test]
    fn failed_revision_is_recorded_and_bounded() -> R<()> {
        let (root, db, repo) = fixture()?;
        let revision = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        db.execute(
            "INSERT INTO search_index_revisions(repo,revision,state,updated) VALUES(?,?, 'building',?)",
            params![repo.id, revision, now()],
        )?;
        let c = context(&db, root.path());
        mark_failed(&c, &repo.id, revision, &"x".repeat(600))?;
        let (state, error): (String, String) = db.query_row(
            "SELECT state,error FROM search_index_revisions WHERE repo=?",
            [&repo.id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        assert_eq!(state, "failed");
        assert_eq!(error.chars().count(), 512);
        Ok(())
    }
}
