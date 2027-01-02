// [INPUT]: 可见仓库、目标提交和现有协作元数据
// [OUTPUT]: 按仓库与提交持久化的搜索文档、路径覆盖缺口、匹配总数和可查询的索引状态，含 Wiki 与代码符号
// [POS]: 按批写入代码，按变更刷新元数据。SQLite 按目录游标拆分写事务，全部完成后才标为可用，查询仍复核权限
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{git, store::*};
use git2::{ObjectType, Oid, Repository as Bare};

const MAX_BLOB: usize = 2 * 1024 * 1024;
const MAX_FILES: usize = 1_000_000;
const LINE_BATCH: usize = 512;

#[derive(Default)]
struct Document<'a> {
    kind: &'a str,
    path: &'a str,
    number: i64,
    oid: &'a str,
    title: &'a str,
    summary: &'a str,
    content: &'a str,
    updated: i64,
}

fn insert_document(c: &Ctx<'_>, repo: &Repository, revision: &str, doc: Document<'_>) -> R<()> {
    c.db.execute(
        "INSERT INTO search_documents
         (repo,revision,kind,path,number,oid,title,summary,content,updated)
         VALUES(?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(repo,revision,kind,path,number,oid) DO UPDATE SET
         title=excluded.title,summary=excluded.summary,content=excluded.content,updated=excluded.updated",
        params![
            repo.id,
            revision,
            doc.kind, doc.path, doc.number, doc.oid, doc.title, doc.summary, doc.content, doc.updated,
        ],
    )?;
    Ok(())
}

#[derive(Default)]
pub(crate) struct BuildCursor {
    // 只保存树的不可变对象 ID、下一个目录项下标和目录前缀长度。
    stack: Vec<(Oid, usize, usize)>,
    prefix: String,
    files: usize,
    symbols_partial: bool,
}

// 正文行号从 1 开始。第 0 行只记录未覆盖的路径，空 oid 可走已有的 blob 索引。
// 不保存内容，不能作为命中、跨版本复用源或文档计数。
fn record_gap(c: &Ctx<'_>, repo: &Repository, revision: &str, path: &str) -> R<()> {
    insert_document(
        c,
        repo,
        revision,
        Document {
            kind: "code",
            path,
            ..Default::default()
        },
    )
}

struct TreeIndex<'a> {
    repo: &'a Repository,
    bare: &'a Bare,
    revision: &'a str,
    previous_revision: Option<&'a str>,
}

fn visit_tree(
    c: &Ctx<'_>,
    index: &TreeIndex<'_>,
    cursor: &mut BuildCursor,
    batch_size: usize,
) -> R<bool> {
    let TreeIndex {
        repo,
        bare,
        revision,
        previous_revision,
    } = *index;
    let start = std::time::Instant::now();
    let mut entries = 0;
    while let Some((tree_id, next, prefix_len)) = cursor.stack.pop() {
        cursor.prefix.truncate(prefix_len);
        let tree = bare.find_tree(tree_id)?;
        for i in next..tree.len() {
            // 在文件之间让出 SQLite 写锁，保留文件内的符号和行号一致性。
            if entries == batch_size
                || (entries > 0
                    && !c.db.postgres()
                    && start.elapsed() >= Duration::from_millis(200))
            {
                cursor.stack.push((tree_id, i, prefix_len));
                return Ok(false);
            }
            entries += 1;
            let entry = tree.get(i).ok_or_else(stale)?;
            if cursor.files >= MAX_FILES {
                return Err(full().into());
            }
            let Ok(name) = entry.name() else {
                cursor.symbols_partial = true;
                record_gap(c, repo, revision, "")?;
                continue;
            };
            let path = format!("{}{name}", cursor.prefix);
            match entry.kind() {
                Some(ObjectType::Tree) => {
                    cursor.stack.push((tree_id, i + 1, prefix_len));
                    cursor.prefix = format!("{path}/");
                    cursor.stack.push((entry.id(), 0, cursor.prefix.len()));
                    break;
                }
                Some(ObjectType::Blob) => {
                    cursor.files += 1;
                    let supported = crate::search_symbols::language_for_path(&path).is_some();
                    if bare.odb()?.read_header(entry.id())?.0 > MAX_BLOB {
                        record_gap(c, repo, revision, &path)?;
                        cursor.symbols_partial |= supported;
                        continue;
                    }
                    let blob = bare.find_blob(entry.id())?;
                    if blob.is_binary() || blob.content().contains(&0) {
                        cursor.symbols_partial |= supported;
                        continue;
                    }
                    let Ok(text) = std::str::from_utf8(blob.content()) else {
                        record_gap(c, repo, revision, &path)?;
                        cursor.symbols_partial |= supported;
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
                    // 逐批展开 JSON 数组以保留原始行号和换行语义，避免 PostgreSQL 每行一次往返。
                    let rows = c.db.dialect(
                    "SELECT key + 1 AS n, value AS line FROM json_each(?6)",
                    "SELECT n, line FROM jsonb_array_elements_text(?6::jsonb) WITH ORDINALITY AS t(line,n)",
                );
                    let sql = format!(
                    "INSERT INTO search_documents
                     (repo,revision,kind,path,number,oid,title,summary,content,updated)
                     SELECT ?1,?2,'code',?3,?4+n,?5,?3,'line ' || (?4+n),line,?7 FROM ({rows}) AS batch"
                );
                    let mut lines = text.lines();
                    let mut offset = 0_i64;
                    loop {
                        let batch = lines.by_ref().take(LINE_BATCH).collect::<Vec<_>>();
                        if batch.is_empty() {
                            break;
                        }
                        c.db.execute(
                            &sql,
                            params![repo.id, revision, path, offset, oid, encode(&batch)?, now()],
                        )?;
                        offset += batch.len() as i64;
                    }
                }
                _ => {}
            }
        }
    }
    Ok(true)
}

fn index_metadata(c: &Ctx<'_>, repo: &Repository, revision: &str) -> R<()> {
    let name = format!("{}/{}", repo.owner, repo.name);
    insert_document(
        c,
        repo,
        revision,
        Document {
            kind: "repository",
            title: &name,
            summary: &repo.description,
            content: &format!("{name}\n{}", repo.description),
            updated: now(),
            ..Default::default()
        },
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
            Document {
                kind: if item.kind == "mr" {
                    "merge_request"
                } else {
                    "issue"
                },
                number: item.number,
                title: &item.title,
                summary: &item.body,
                content: &format!("{}\n{}\n{}", item.title, item.body, item.author),
                updated: item.updated,
                ..Default::default()
            },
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
            Document {
                kind: "release",
                oid: &release.tag,
                title: &release.name,
                summary: &release.body,
                content: &format!("{}\n{}\n{}", release.tag, release.name, release.body),
                updated: release.published.max(release.created),
                ..Default::default()
            },
        )?;
    }
    index_wiki(c, repo, revision)?;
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
            c,
            repo,
            revision,
            Document {
                kind: "wiki",
                path: &path,
                number: version,
                title: &title,
                summary: &body,
                content: &content,
                updated,
                ..Default::default()
            },
        )?;
    }
    Ok(())
}

pub(crate) struct BuildStart {
    pub(crate) previous_revision: Option<String>,
}

pub(crate) fn begin(
    c: &Ctx<'_>,
    repo: &Repository,
    revision: &str,
    full: bool,
) -> R<Option<BuildStart>> {
    ensure!(
        !revision.is_empty() && git::oid(revision),
        bad("index revision")
    );
    let dir = git::path(c, repo);
    let head = git::resolve(&dir, &format!("refs/heads/{}", repo.branch)).ok();
    if head.as_deref() != Some(revision) {
        return Ok(None);
    }
    // 同一提交上的协作写入无需重扫 Git。升级前的文档没有符号覆盖，仍须完整构建。
    if !full
        && c.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM search_index_revisions
         WHERE repo=? AND revision=? AND state='ready' AND symbols_ready)",
            params![repo.id, revision],
            |row| row.get::<_, bool>(0),
        )?
    {
        c.db.execute(
            "DELETE FROM search_documents WHERE repo=? AND revision=? AND kind<>'code'",
            params![repo.id, revision],
        )?;
        index_metadata(c, repo, revision)?;
        c.db.execute(
            "UPDATE search_index_revisions SET updated=? WHERE repo=? AND revision=?",
            params![now(), repo.id, revision],
        )?;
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
    Ok(Some(BuildStart {
        previous_revision: previous_revision.filter(|_| !full),
    }))
}

#[cfg(test)]
pub(crate) fn build(
    c: &Ctx<'_>,
    repo: &Repository,
    revision: &str,
    previous: Option<&str>,
) -> R<()> {
    let mut cursor = BuildCursor::default();
    while !cursor.advance(c, repo, revision, previous, usize::MAX)? {}
    Ok(())
}

impl BuildCursor {
    pub(crate) fn advance(
        &mut self,
        c: &Ctx<'_>,
        repo: &Repository,
        revision: &str,
        previous_revision: Option<&str>,
        batch_size: usize,
    ) -> R<bool> {
        ensure!(
            !revision.is_empty() && git::oid(revision),
            bad("index revision")
        );
        let bare = Bare::open_bare(git::path(c, repo))?;
        if self.stack.is_empty() {
            let commit = bare.find_commit(revision.parse()?)?;
            self.stack.push((commit.tree_id(), 0, 0));
        }
        let index = TreeIndex {
            repo,
            bare: &bare,
            revision,
            previous_revision,
        };
        if !visit_tree(c, &index, self, batch_size)? {
            return Ok(false);
        }
        // 只在最后一批读取协作元数据，避免发布批次之间已经过时的内容。
        index_metadata(c, repo, revision)?;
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
                params![now(), now(), self.symbols_partial, repo.id, revision],
            )? == 1,
            stale()
        );
        Ok(true)
    }
}

pub(crate) fn ready(c: &Ctx<'_>, repo: &Repository, revision: &str) -> R<bool> {
    c.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM search_index_revisions WHERE repo=? AND revision=? AND state='ready')",
        params![repo.id, revision],
        |row| row.get(0),
    )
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

pub(crate) struct CodePage {
    pub hits: Vec<SearchHit>,
    pub truncated: bool,
    pub incomplete: bool,
    pub total: i64,
}

/// total 用于扣减跨仓偏移。只在跳过整仓且偏移非零时额外计数。
pub(crate) fn search_code_counted(
    c: &Ctx<'_>,
    repo: &Repository,
    revision: &str,
    query: &str,
    path: &str,
    after: i64,
    max: usize,
) -> R<Option<CodePage>> {
    if !ready(c, repo, revision)? {
        return Ok(None);
    }
    let contains =
        c.db.dialect("instr(content, ?) > 0", "POSITION(? IN content) > 0");
    let path_filter = c.db.dialect(
        "(?='' OR path=? OR substr(path,1,?)=?)",
        "(?='' OR path=? OR substr(path,1,?::integer)=?)",
    );
    let filter = format!(
        "repo=? AND revision=? AND kind='code' AND number>0 AND {contains} AND {path_filter}"
    );
    let prefix = format!("{path}/");
    let length = prefix.chars().count() as i64;
    let incomplete = c.db.query_row(
        &format!(
            "SELECT EXISTS(SELECT 1 FROM search_documents
            WHERE repo=? AND revision=? AND kind='code' AND oid='' AND number=0
            AND (path='' OR {path_filter}))"
        ),
        params![repo.id, revision, path, path, length, prefix],
        |row| row.get(0),
    )?;
    let rows = c.db.rows(
        &format!(
            "SELECT path,number,content FROM search_documents
         WHERE {filter}
         ORDER BY path,number,oid LIMIT ? OFFSET ?"
        ),
        params![
            repo.id,
            revision,
            query,
            path,
            path,
            length,
            prefix,
            (max + 1) as i64,
            after,
        ],
        |row| {
            let line: String = row.get(2)?;
            let at = line.find(query).unwrap_or_default();
            let start = line.floor_char_boundary(at.saturating_sub(256));
            let end = line.floor_char_boundary((start + 1024).min(line.len()));
            Ok(SearchHit {
                repo: format!("{}/{}", repo.owner, repo.name),
                path: row.get(0)?,
                line: row.get(1)?,
                snippet: line[start..end].to_string(),
                oid: revision.to_owned(),
            })
        },
    )?;
    let total = if rows.is_empty() && after > 0 {
        c.db.query_row(
            &format!("SELECT COUNT(*) FROM search_documents WHERE {filter}"),
            params![repo.id, revision, query, path, path, length, prefix],
            |row| row.get(0),
        )?
    } else {
        after.saturating_add(rows.len() as i64)
    };
    let truncated = rows.len() > max;
    Ok(Some(CodePage {
        hits: rows.into_iter().take(max).collect(),
        truncated,
        incomplete,
        total,
    }))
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
            token_expires: 0,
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
        record_gap(&c, &repo, revision, "src2/large.txt")?;
        let page = search_code_counted(&c, &repo, revision, "literal %", "src", 0, 50)?
            .expect("ready index");
        assert!(!page.incomplete);
        assert_eq!(page.total, 1);
        let hits = page.hits;
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].path, "src/main.rs");
        assert_eq!(hits[0].oid, revision);
        let missing = search_code_counted(&c, &repo, revision, "absent", "src2", 0, 50)?
            .expect("ready index");
        assert!(missing.incomplete && missing.hits.is_empty() && !missing.truncated);
        assert_eq!(missing.total, 0);
        Ok(())
    }

    #[test]
    fn metadata_builder_indexes_current_wiki_only() -> R<()> {
        let (root, db, repo) = fixture()?;
        let revision = "cccccccccccccccccccccccccccccccccccccccc";
        db.execute(
            "INSERT INTO wiki_revisions(repo,path,version,seq,title,body,author,updated,action,source_version)
             VALUES(?,?,?,?,?,?,?,?,?,?)",
            params![repo.id, "guide/start", 1_i64, 1_i64, "Getting started",
                "Wiki needle", "alice", now(), "created", 0_i64],
        )?;
        db.execute(
            "INSERT INTO wiki_revisions(repo,path,version,seq,title,body,author,updated,action,source_version)
             VALUES(?,?,?,?,?,?,?,?,?,?)",
            params![repo.id, "guide/removed", 1_i64, 2_i64, "Removed",
                "Hidden", "alice", now(), "created", 0_i64],
        )?;
        db.execute(
            "INSERT INTO wiki_revisions(repo,path,version,seq,title,body,author,updated,action,source_version)
             VALUES(?,?,?,?,?,?,?,?,?,?)",
            params![repo.id, "guide/removed", 2_i64, 3_i64, "Removed",
                "", "alice", now(), "deleted", 0_i64],
        )?;
        let c = context(&db, root.path());
        index_metadata(&c, &repo, revision)?;
        let rows = c.db.rows(
            "SELECT kind,path,number,oid,content FROM search_documents
             WHERE repo=? AND revision=? AND kind='wiki'
             ORDER BY path,oid",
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
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].0, "wiki");
        assert_eq!(rows[0].1, "guide/start");
        assert_eq!(rows[0].2, 1);
        assert!(rows[0].4.contains("Getting started"));
        Ok(())
    }

    #[test]
    fn sqlite_batches_resume_nested_trees_and_hide_partial_results() -> R<()> {
        let (root, db, repo) = fixture()?;
        let c = context(&db, root.path());
        let bare = Bare::init_bare(git::path(&c, &repo))?;
        let sig = git2::Signature::now("Test", "test@example.invalid")?;
        let blob = bare.blob(b"fn needle() {}\n")?;
        let mut sub = bare.treebuilder(None)?;
        sub.insert("nested.rs", blob, 0o100644)?;
        let mut tree = bare.treebuilder(None)?;
        tree.insert("a.rs", blob, 0o100644)?;
        tree.insert("b", sub.write()?, 0o040000)?;
        tree.insert("c", sub.write()?, 0o040000)?;
        tree.insert("z.rs", blob, 0o100644)?;
        let revision = bare
            .commit(
                Some("refs/heads/main"),
                &sig,
                &sig,
                "test",
                &bare.find_tree(tree.write()?)?,
                &[],
            )?
            .to_string();
        let search = || search_code_counted(&c, &repo, &revision, "needle", "", 0, 10);
        assert!(begin(&c, &repo, &revision, false)?.is_some());
        let mut interrupted = BuildCursor::default();
        assert!(!interrupted.advance(&c, &repo, &revision, None, 1)?);
        assert_eq!(interrupted.files, 1);
        assert!(search()?.is_none());
        // 新领取从头重建同一版本，清理上批已经提交的部分文档。
        assert!(begin(&c, &repo, &revision, false)?.is_some());
        let mut cursor = BuildCursor::default();
        while !cursor.advance(&c, &repo, &revision, None, 1)? {
            assert!(search()?.is_none());
        }
        assert_eq!(cursor.files, 4);
        let page = search()?.expect("finished revision");
        assert_eq!(
            page.hits
                .iter()
                .map(|hit| hit.path.as_str())
                .collect::<Vec<_>>(),
            ["a.rs", "b/nested.rs", "c/nested.rs", "z.rs"]
        );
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
