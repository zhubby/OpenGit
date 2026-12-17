// [INPUT]: 仓库管理员令牌和固定的仓库协作表
// [OUTPUT]: 逐页复核权限的 JSON Lines 流，含讨论、Wiki 修订、共享片段和历史映射
// [POS]: 只导出当前仓库的记录，个人片段、跨仓项目和凭证不会进入导出
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{forum, snippets, store::*, transport::*, wiki};

fn authorized(c: &Ctx, key: &str) -> R<String> {
    let r = c.repo(key, 1)?;
    ensure!(r.role == 5 && c.permissions.is_empty(), denied());
    Ok(r.id)
}

async fn send(tx: &SendTo<Chunk>, table: &str, body: &str) -> R<()> {
    let line = format!("{{\"type\":\"{table}\",\"data\":{body}}}\n");
    for buf in line.as_bytes().chunks(65536) {
        tx.send(Ok(Chunk {
            data: buf.to_vec(),
            meta: None,
        }))
        .await?;
    }
    Ok(())
}

// 每一页使用同一事务做鉴权和查询。游标使用不可修改的键，避免删除前页记录后跳项。
fn page(c: &Ctx, repo: &str, table: &str, last: i64) -> R<Vec<(i64, String)>> {
    authorized(c, repo)?;
    match table {
        "forum_topics" => list(
            c.db,
            "SELECT repo,id,category,title,body,author,closed,answer,version,created,updated
             FROM forum_topics WHERE repo=? AND id>? ORDER BY id LIMIT 32",
            params![repo, last],
            |row| {
                let topic = forum::topic_row(row)?;
                Ok((topic.id, encode(&topic)?))
            },
        ),
        "forum_replies" => list(
            c.db,
            "SELECT repo,topic,id,reply_to,body,author,version,created,updated
             FROM forum_replies WHERE repo=? AND id>? ORDER BY id LIMIT 32",
            params![repo, last],
            |row| {
                let reply = forum::reply_row(row)?;
                Ok((reply.id, encode(&reply)?))
            },
        ),
        "wiki_revisions" => list(
            c.db,
            "SELECT repo,path,version,title,body,author,updated,action,source_version,seq
             FROM wiki_revisions WHERE repo=? AND seq>? ORDER BY seq LIMIT 8",
            params![repo, last],
            |row| Ok((row.get(9)?, encode(&wiki::page(row)?)?)),
        ),
        "history_mappings" => {
            // 和 ListHistoryMappings 一样，外部身份映射只对完整个人令牌可见。
            if c.unrestricted().is_err() {
                return Ok(Vec::new());
            }
            list(
                c.db,
                "SELECT seq,body FROM history_mappings WHERE repo=? AND seq>? ORDER BY seq LIMIT 32",
                params![repo, last],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
        }
        _ => list(
            c.db,
            &format!(
                "SELECT rowid,body FROM {table} WHERE repo=? AND rowid>? ORDER BY rowid LIMIT 32"
            ),
            params![repo, last],
            |row| Ok((row.get(0)?, row.get(1)?)),
        ),
    }
}

pub async fn export(app: &App, req: Request<Repo>) -> Result<Response<Stream<Chunk>>, Status> {
    let digest = bearer(&req)?;
    let key = req.into_inner().repo;
    let app = app.clone();
    let repo = app
        .run(digest.clone(), move |c| authorized(c, &key))
        .await?;
    Ok(pipe(move |tx| async move {
        let key = repo.clone();
        let categories = app
            .run(digest.clone(), move |c| {
                authorized(c, &key)?;
                forum::list_forum_categories(c, Repo { repo: key })
            })
            .await?;
        for category in categories.categories {
            if category.name != "general" {
                send(&tx, "forum_categories", &encode(&category)?).await?;
            }
        }
        for table in [
            "metadata",
            "items",
            "comments",
            "reviews",
            "checks",
            "releases",
            "assets",
            "forum_topics",
            "forum_replies",
            "wiki_revisions",
            "history_mappings",
        ] {
            let mut last = 0;
            loop {
                let key = repo.clone();
                let rows = app
                    .run(digest.clone(), move |c| page(c, &key, table, last))
                    .await?;
                if rows.is_empty() {
                    break;
                }
                for (id, body) in rows {
                    last = id;
                    send(&tx, table, &body).await?;
                }
            }
        }
        let mut cursor = (String::new(), 0_i64);
        loop {
            let key = repo.clone();
            let rows = app
                .run(digest.clone(), move |c| {
                    authorized(c, &key)?;
                    snippets::shared_versions(c, &key, &cursor.0, cursor.1)
                })
                .await?;
            let Some(last) = rows.last() else { break };
            cursor = (last.id.clone(), last.version);
            for row in rows {
                send(&tx, "snippet_versions", &encode(&row)?).await?;
            }
        }
        Ok(())
    }))
}
