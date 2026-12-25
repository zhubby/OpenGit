// [INPUT]: 经过令牌鉴权的仓库、Wiki 相对路径、Markdown 正文和版本条件
// [OUTPUT]: 可按快照分页检索的页面、修订历史、仓库事件和搜索索引任务
// [POS]: 追加写入版本，删除和恢复均保留历史，并在同一写事务中刷新搜索索引
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::*;

fn check_path(path: &str) -> R<()> {
    ensure!(
        path.len() <= 512
            && path.split('/').all(|part| {
                (1..=128).contains(&part.len())
                    && !part.starts_with(['.', ' '])
                    && !part.ends_with(['.', ' '])
                    && part
                        .chars()
                        .all(|ch| ch.is_alphanumeric() || "-_. ".contains(ch))
            }),
        bad("invalid wiki path")
    );
    Ok(())
}

pub(crate) fn page(row: &Row) -> R<WikiPage> {
    Ok(WikiPage {
        repo: row.get(0)?,
        path: row.get(1)?,
        version: row.get(2)?,
        title: row.get(3)?,
        body: row.get(4)?,
        author: row.get(5)?,
        updated: row.get(6)?,
        action: row.get(7)?,
        source_version: row.get(8)?,
    })
}

fn revision(c: &Ctx, repo: &str, path: &str, version: i64) -> R<WikiPage> {
    check_path(path)?;
    ensure!(version >= 0, bad("invalid wiki version"));
    c.db.query_row(
        "SELECT repo,path,version,title,body,author,updated,action,source_version
         FROM wiki_revisions WHERE repo=?1 AND path=?2 AND (?3=0 OR version=?3)
         ORDER BY version DESC LIMIT 1",
        params![repo, path, version],
        page,
    )
}

fn current(c: &Ctx, repo: &str, path: &str, version: i64) -> R<WikiPage> {
    ensure!(version > 0, bad("wiki version required"));
    let latest = revision(c, repo, path, 0)?;
    ensure!(latest.version == version, stale());
    Ok(latest)
}

fn snapshot(c: &Ctx, repo: &str) -> R<i64> {
    c.db.query_row(
        "SELECT COALESCE(MAX(seq),0) FROM wiki_revisions WHERE repo=?",
        params![repo],
        |r| r.get(0),
    )
}

// 版本检查、仓库序号分配、正文和事件在同一个串行写事务内完成。
fn append(c: &Ctx, mut entry: WikiPage, action: &str) -> R<WikiPage> {
    crate::security::space(c.root, (entry.body.len() + entry.title.len()) as u64)?;
    let seq = snapshot(c, &entry.repo)?.checked_add(1).ok_or_else(full)?;
    entry.version = entry.version.checked_add(1).ok_or_else(full)?;
    entry.author.clone_from(&c.user);
    entry.updated = now();
    entry.action = action.into();
    c.db.execute(
        "INSERT INTO wiki_revisions(repo,path,version,seq,title,body,author,updated,action,source_version)
         VALUES(?,?,?,?,?,?,?,?,?,?)",
        params![
            entry.repo, entry.path, entry.version, seq, entry.title, entry.body,
            entry.author, entry.updated, entry.action, entry.source_version
        ],
    )?;
    let event_id = c.event(&entry.repo, &format!("wiki.{action}"), &entry.path, 0)?;
    let repo = c.lookup(&entry.repo)?;
    crate::platform_tasks::enqueue_current_search_index(c, &repo, event_id)?;
    // 只写令牌可以提交整页，但删除和恢复的响应不能透露以前保存的内容。
    if c.require("code:read").is_err() {
        entry.title.clear();
        entry.body.clear();
    }
    Ok(entry)
}

pub(crate) fn put_wiki_page(c: &Ctx, x: WikiEdit) -> R<WikiPage> {
    let repo = c.repo(&x.repo, 3)?.id;
    check_path(&x.path)?;
    ensure!(
        !x.title.trim().is_empty()
            && x.title.len() <= 512
            && !x.title.chars().any(char::is_control),
        bad("invalid wiki title")
    );
    ensure!(!x.body.contains('\0'), bad("invalid wiki body"));
    ensure!(x.body.len() <= 256 * 1024, full());
    let action = if x.version == 0 {
        ensure!(
            revision(c, &repo, &x.path, 0).optional()?.is_none(),
            Status::already_exists("wiki path exists, edit or restore it")
        );
        "created"
    } else {
        let latest = current(c, &repo, &x.path, x.version)?;
        ensure!(
            latest.action != "deleted",
            blocked("restore deleted wiki page first")
        );
        "updated"
    };
    append(
        c,
        WikiPage {
            repo,
            path: x.path,
            title: x.title,
            body: x.body,
            version: x.version,
            ..Default::default()
        },
        action,
    )
}

pub(crate) fn get_wiki_page(c: &Ctx, x: WikiKey) -> R<WikiPage> {
    let repo = c.repo(&x.repo, 1)?.id;
    let entry = revision(c, &repo, &x.path, x.version)?;
    ensure!(x.version > 0 || entry.action != "deleted", absent());
    Ok(entry)
}

pub(crate) fn delete_wiki_page(c: &Ctx, x: WikiKey) -> R<WikiPage> {
    let repo = c.repo(&x.repo, 3)?.id;
    let mut entry = current(c, &repo, &x.path, x.version)?;
    ensure!(entry.action != "deleted", absent());
    entry.body.clear();
    entry.source_version = 0;
    append(c, entry, "deleted")
}

pub(crate) fn restore_wiki_page(c: &Ctx, x: WikiRestore) -> R<WikiPage> {
    let repo = c.repo(&x.repo, 3)?.id;
    current(c, &repo, &x.path, x.version)?;
    ensure!(
        (1..x.version).contains(&x.source_version),
        bad("invalid wiki source version")
    );
    let mut entry = revision(c, &repo, &x.path, x.source_version)?;
    ensure!(
        entry.action != "deleted",
        blocked("cannot restore a deletion")
    );
    entry.source_version = x.source_version;
    entry.version = x.version;
    append(c, entry, "restored")
}

pub(crate) fn list_wiki_history(c: &Ctx, x: WikiHistoryQuery) -> R<WikiHistory> {
    let repo = c.repo(&x.repo, 1)?.id;
    check_path(&x.path)?;
    ensure!(x.before >= 0, bad("invalid wiki cursor"));
    let count = limit(x.limit);
    let mut versions = list(
        c.db,
        "SELECT repo,path,version,title,'',author,updated,action,source_version
         FROM wiki_revisions WHERE repo=?1 AND path=?2 AND (?3=0 OR version<?3)
         ORDER BY version DESC LIMIT ?4",
        params![repo, x.path, x.before, count + 1],
        page,
    )?;
    let next = if versions.len() > count as usize {
        versions.truncate(count as usize);
        versions.last().map_or(0, |entry| entry.version)
    } else {
        0
    };
    Ok(WikiHistory { versions, next })
}

pub(crate) fn list_wiki_pages(c: &Ctx, x: WikiQuery) -> R<WikiPages> {
    let repo = c.repo(&x.repo, 1)?.id;
    ensure!(
        x.query.len() <= 512 && !x.query.contains('\0'),
        bad("invalid wiki query")
    );
    let latest = snapshot(c, &repo)?;
    ensure!(
        (0..=latest).contains(&x.snapshot),
        bad("invalid wiki snapshot")
    );
    let snapshot = if x.snapshot == 0 { latest } else { x.snapshot };
    ensure!(
        (0..=snapshot).contains(&x.after),
        bad("invalid wiki cursor")
    );

    // 只匹配快照内各路径的最后一次修订。导出正文时控制单次响应在 4 MiB 以内。
    let count = limit(x.limit).min(if x.include_body { 10 } else { 200 });
    let matches = c.db.dialect(
        "instr(w.path,?5)>0 OR instr(w.title,?5)>0 OR instr(w.body,?5)>0",
        "strpos(w.path,?5)>0 OR strpos(w.title,?5)>0 OR strpos(w.body,?5)>0",
    );
    let sql = format!(
        "SELECT w.repo,w.path,w.version,w.title,CASE WHEN ?6 THEN w.body ELSE '' END,
                w.author,w.updated,w.action,w.source_version,w.seq
         FROM wiki_revisions w
         WHERE w.repo=?1 AND w.seq>?2 AND w.seq<=?3
             AND NOT EXISTS(SELECT 1 FROM wiki_revisions newer
                            WHERE newer.repo=w.repo AND newer.path=w.path
                              AND newer.seq>w.seq AND newer.seq<=?3)
             AND (?4 OR w.action<>'deleted')
             AND (?5='' OR {matches})
         ORDER BY w.seq LIMIT ?7"
    );
    let mut rows = list(
        c.db,
        &sql,
        params![
            repo,
            x.after,
            snapshot,
            x.include_deleted,
            x.query,
            x.include_body,
            count + 1
        ],
        |row| Ok((page(row)?, row.get::<_, i64>(9)?)),
    )?;
    let next = if rows.len() > count as usize {
        rows.truncate(count as usize);
        rows.last().map_or(0, |(_, seq)| *seq)
    } else {
        0
    };
    Ok(WikiPages {
        pages: rows.into_iter().map(|(entry, _)| entry).collect(),
        next,
        snapshot,
    })
}
