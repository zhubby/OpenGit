// [INPUT]: 已认证用户、仓库角色、分类、讨论主题与回复
// [OUTPUT]: 按仓库隔离的讨论、采纳答案、检索、事件和通知
// [POS]: 复用工作项的提及通知，讨论 ID 与 Issue/MR 编号分离
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{issues::mentions, store::*};

const GENERAL: &str = "general";

fn writable(c: &Ctx, key: &str) -> R<Repository> {
    let repo = c.repo(key, 1)?;
    ensure!(!repo.archived, blocked("archived"));
    Ok(repo)
}

fn validate_category(value: &str) -> R<()> {
    ensure!(
        !value.is_empty()
            && value.len() <= 80
            && value.trim() == value
            && !value.chars().any(char::is_control),
        bad("category")
    );
    Ok(())
}

pub(crate) fn create_forum_category(c: &Ctx, mut x: ForumCategory) -> R<ForumCategory> {
    x.repo = c.repo(&x.repo, 2)?.id;
    validate_category(&x.name)?;
    ensure!(
        x.name != GENERAL,
        Status::already_exists("default category")
    );
    let count: i64 = c.db.query_row(
        "SELECT count(*) FROM forum_categories WHERE repo=?",
        [&x.repo],
        |row| row.get(0),
    )?;
    ensure!(count < 199, full());
    c.db.execute(
        "INSERT INTO forum_categories(repo,name) VALUES(?,?)",
        params![x.repo, x.name],
    )?;
    c.event(&x.repo, "discussion.category.created", &x.name, 0)?;
    Ok(x)
}

pub(crate) fn list_forum_categories(c: &Ctx, x: Repo) -> R<ForumCategories> {
    let repo = c.repo(&x.repo, 1)?.id;
    let mut categories = vec![ForumCategory {
        repo: repo.clone(),
        name: GENERAL.into(),
    }];
    categories.extend(list(
        c.db,
        "SELECT repo,name FROM forum_categories WHERE repo=? ORDER BY name",
        [&repo],
        |r| {
            Ok(ForumCategory {
                repo: r.get(0)?,
                name: r.get(1)?,
            })
        },
    )?);
    Ok(ForumCategories { categories })
}

pub(crate) fn delete_forum_category(c: &Ctx, x: ForumCategory) -> R<Empty> {
    let repo = c.repo(&x.repo, 2)?.id;
    validate_category(&x.name)?;
    ensure!(x.name != GENERAL, blocked("default category"));
    let used: bool = c.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM forum_topics WHERE repo=? AND category=?)",
        params![repo, x.name],
        |r| r.get(0),
    )?;
    ensure!(!used, blocked("category in use"));
    ensure!(
        c.db.execute(
            "DELETE FROM forum_categories WHERE repo=? AND name=?",
            params![repo, x.name],
        )? == 1,
        absent()
    );
    c.event(&repo, "discussion.category.deleted", &x.name, 0)?;
    Ok(Empty {})
}

fn validate_body(body: &str) -> R<()> {
    ensure!(
        !body.trim().is_empty() && body.len() <= 65536 && !body.contains('\0'),
        bad("body")
    );
    Ok(())
}

fn validate_topic(c: &Ctx, topic: &ForumTopic) -> R<()> {
    ensure!(
        !topic.title.trim().is_empty()
            && topic.title.len() <= 512
            && !topic.title.chars().any(char::is_control),
        bad("title")
    );
    validate_body(&topic.body)?;
    validate_category(&topic.category)?;
    if topic.category != GENERAL {
        c.db.query_row(
            "SELECT 1 FROM forum_categories WHERE repo=? AND name=?",
            params![topic.repo, topic.category],
            |_| Ok(()),
        )?;
    }
    Ok(())
}

pub(crate) fn create_forum_topic(c: &Ctx, x: NewForumTopic) -> R<ForumTopic> {
    let created = now();
    let mut t = ForumTopic {
        repo: writable(c, &x.repo)?.id,
        category: if x.category.is_empty() {
            GENERAL.into()
        } else {
            x.category
        },
        title: x.title,
        body: x.body,
        author: c.user.clone(),
        created,
        updated: created,
        version: 1,
        ..Default::default()
    };
    validate_topic(c, &t)?;
    // 事件 number 留给工作项时间线，创建事件的 id 即讨论 ID。
    t.id = c.event(&t.repo, "discussion.created", &t.title, 0)?;
    c.db.execute(
        "INSERT INTO forum_topics(repo,id,category,title,body,author,created,updated)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?7)",
        params![
            t.repo, t.id, t.category, t.title, t.body, t.author, t.created
        ],
    )?;
    mentions(c, &t.repo, t.id, &t.body)?;
    Ok(t)
}

pub(crate) fn topic_row(r: &Row) -> R<ForumTopic> {
    Ok(ForumTopic {
        repo: r.get(0)?,
        id: r.get(1)?,
        category: r.get(2)?,
        title: r.get(3)?,
        body: r.get(4)?,
        author: r.get(5)?,
        closed: r.get(6)?,
        answer: r.get(7)?,
        version: r.get(8)?,
        created: r.get(9)?,
        updated: r.get(10)?,
    })
}

fn topic(c: &Ctx, repo: &str, id: i64) -> R<ForumTopic> {
    c.db.query_row(
        "SELECT repo,id,category,title,body,author,closed,answer,version,created,updated
         FROM forum_topics WHERE repo=? AND id=?",
        params![repo, id],
        topic_row,
    )
}

pub(crate) fn get_forum_topic(c: &Ctx, x: ForumKey) -> R<ForumTopic> {
    topic(c, &c.repo(&x.repo, 1)?.id, x.id)
}

// 每条最多 64 KiB 正文，单页控制在 gRPC 的默认接收上限内。
fn page_size(size: i64) -> i64 {
    limit(size).min(50)
}

pub(crate) fn list_forum_topics(c: &Ctx, x: ForumQuery) -> R<ForumTopics> {
    let repo = c.repo(&x.repo, 1)?.id;
    ensure!(
        x.after >= 0 && x.query.len() <= 512 && !x.query.contains('\0'),
        bad("query")
    );
    if !x.category.is_empty() {
        validate_category(&x.category)?;
    }
    let matches = c.db.dialect(
        "instr(lower(t.title),lower(?6))>0 OR instr(lower(t.body),lower(?6))>0
          OR EXISTS(SELECT 1 FROM forum_replies r WHERE r.repo=t.repo AND r.topic=t.id AND instr(lower(r.body),lower(?6))>0)",
        "strpos(lower(t.title),lower(?6))>0 OR strpos(lower(t.body),lower(?6))>0
          OR EXISTS(SELECT 1 FROM forum_replies r WHERE r.repo=t.repo AND r.topic=t.id AND strpos(lower(r.body),lower(?6))>0)",
    );
    let sql = format!(
        "SELECT repo,id,category,title,body,author,closed,answer,version,created,updated
         FROM forum_topics t WHERE repo=?1 AND id>?2 AND (?3='' OR category=?3)
          AND (?4 OR closed=?5) AND (?6='' OR {matches}) ORDER BY id LIMIT ?7"
    );
    let topics = list(
        c.db,
        &sql,
        params![
            repo,
            x.after,
            x.category,
            x.closed.is_none(),
            x.closed.unwrap_or_default(),
            x.query,
            page_size(x.limit)
        ],
        topic_row,
    )?;
    Ok(ForumTopics { topics })
}

pub(crate) fn update_forum_topic(c: &Ctx, x: ForumTopicPatch) -> R<ForumTopic> {
    let r = writable(c, &x.repo)?;
    let mut t = topic(c, &r.id, x.id)?;
    ensure!(t.author == c.user || r.role >= 2, denied());
    ensure!(t.version == x.version, stale());
    let edit = x.category.is_some() || x.title.is_some() || x.body.is_some();
    ensure!(
        u8::from(edit) + u8::from(x.closed.is_some()) + u8::from(x.answer.is_some()) == 1,
        bad("choose one of edit, close or answer")
    );
    ensure!(
        !t.closed || x.closed == Some(false),
        blocked("discussion closed")
    );
    let mut recipients = vec![t.author.clone()];
    let body_changed = x.body.is_some();
    let action = if let Some(closed) = x.closed {
        ensure!(t.closed != closed, blocked("already in requested state"));
        t.closed = closed;
        if closed {
            "discussion.closed"
        } else {
            "discussion.reopened"
        }
    } else if let Some(answer) = x.answer {
        ensure!(answer >= 0, bad("answer"));
        ensure!(answer != t.answer, blocked("answer unchanged"));
        for id in [t.answer, answer] {
            if id != 0 {
                recipients.push(reply(c, &t, id)?.author);
            }
        }
        t.answer = answer;
        if answer == 0 {
            "discussion.unanswered"
        } else {
            "discussion.answered"
        }
    } else {
        if let Some(value) = x.title {
            t.title = value;
        }
        if let Some(value) = x.body {
            t.body = value;
        }
        if let Some(value) = x.category {
            t.category = value;
        }
        validate_topic(c, &t)?;
        "discussion.updated"
    };
    t.updated = now();
    ensure!(c.db.execute(
        "UPDATE forum_topics SET category=?,title=?,body=?,closed=?,answer=?,updated=?,version=version+1
         WHERE repo=? AND id=? AND version=?",
        params![t.category,t.title,t.body,t.closed,t.answer,t.updated,t.repo,t.id,t.version],
    )? == 1, stale());
    t.version += 1;
    let e = c.event(&t.repo, action, &t.id.to_string(), 0)?;
    for login in recipients {
        c.notify(&t.repo, e, &login)?;
    }
    if body_changed {
        mentions(c, &t.repo, e, &t.body)?;
    }
    // 部分更新不能让只有写权限的令牌读出其他作者的原帖。
    if c.require("issues:read").is_err() {
        return Ok(ForumTopic {
            repo: t.repo,
            id: t.id,
            version: t.version,
            ..Default::default()
        });
    }
    Ok(t)
}

pub(crate) fn delete_forum_topic(c: &Ctx, x: ForumTopicDelete) -> R<Empty> {
    let repo = writable(c, &x.repo)?;
    let t = topic(c, &repo.id, x.id)?;
    ensure!(repo.role >= 2 || t.author == c.user, denied());
    ensure!(t.version == x.version, stale());
    if repo.role < 2 {
        let others: bool = c.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM forum_replies WHERE repo=? AND topic=? AND author<>?)",
            params![repo.id, t.id, c.user],
            |row| row.get(0),
        )?;
        ensure!(!others, denied());
    }
    ensure!(
        c.db.execute(
            "DELETE FROM forum_topics WHERE repo=? AND id=? AND version=?",
            params![repo.id, t.id, x.version],
        )? == 1,
        stale()
    );
    let e = c.event(&repo.id, "discussion.deleted", &t.id.to_string(), 0)?;
    c.notify(&repo.id, e, &t.author)?;
    Ok(Empty {})
}

pub(crate) fn reply_row(r: &Row) -> R<ForumReply> {
    Ok(ForumReply {
        repo: r.get(0)?,
        topic: r.get(1)?,
        id: r.get(2)?,
        reply_to: r.get(3)?,
        body: r.get(4)?,
        author: r.get(5)?,
        version: r.get(6)?,
        created: r.get(7)?,
        updated: r.get(8)?,
    })
}

fn reply(c: &Ctx, t: &ForumTopic, id: i64) -> R<ForumReply> {
    c.db.query_row(
        "SELECT repo,topic,id,reply_to,body,author,version,created,updated
         FROM forum_replies WHERE repo=? AND topic=? AND id=?",
        params![t.repo, t.id, id],
        reply_row,
    )
}

pub(crate) fn list_forum_replies(c: &Ctx, x: ForumReplyQuery) -> R<ForumReplies> {
    let repo = c.repo(&x.repo, 1)?.id;
    ensure!(x.after >= 0, bad("after"));
    topic(c, &repo, x.topic)?;
    let replies = list(
        c.db,
        "SELECT repo,topic,id,reply_to,body,author,version,created,updated
         FROM forum_replies WHERE repo=? AND topic=? AND id>? ORDER BY id LIMIT ?",
        params![repo, x.topic, x.after, page_size(x.limit)],
        reply_row,
    )?;
    Ok(ForumReplies { replies })
}

// 回复变更也使主题版本前进，防止采纳时看到的回复已变动、删除时漏看新回复。
fn reply_event(c: &Ctx, t: &ForumTopic, action: &str, id: i64) -> R<i64> {
    ensure!(c.db.execute(
        "UPDATE forum_topics SET version=version+1,updated=? WHERE repo=? AND id=? AND version=?",
        params![now(),t.repo,t.id,t.version],
    )? == 1, stale());
    let detail = if id == 0 {
        t.id.to_string()
    } else {
        format!("{}/{}", t.id, id)
    };
    let e = c.event(&t.repo, action, &detail, 0)?;
    c.notify(&t.repo, e, &t.author)?;
    Ok(e)
}

pub(crate) fn create_forum_reply(c: &Ctx, x: NewForumReply) -> R<ForumReply> {
    let repo = writable(c, &x.repo)?;
    let t = topic(c, &repo.id, x.topic)?;
    ensure!(!t.closed, blocked("discussion closed"));
    validate_body(&x.body)?;
    ensure!(x.reply_to >= 0, bad("reply_to"));
    let id = reply_event(c, &t, "discussion.reply.created", 0)?;
    if x.reply_to != 0 {
        let parent = reply(c, &t, x.reply_to)?;
        c.notify(&t.repo, id, &parent.author)?;
    }
    let created = now();
    c.db.execute(
        "INSERT INTO forum_replies(repo,topic,id,reply_to,body,author,created,updated)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?7)",
        params![t.repo, t.id, id, x.reply_to, x.body, c.user, created],
    )?;
    mentions(c, &t.repo, id, &x.body)?;
    Ok(ForumReply {
        repo: t.repo,
        topic: t.id,
        id,
        reply_to: x.reply_to,
        body: x.body,
        author: c.user.clone(),
        version: 1,
        created,
        updated: created,
    })
}

pub(crate) fn update_forum_reply(c: &Ctx, x: ForumReplyPatch) -> R<ForumReply> {
    let repo = writable(c, &x.repo)?;
    let t = topic(c, &repo.id, x.topic)?;
    let mut row = reply(c, &t, x.id)?;
    ensure!(row.author == c.user, denied());
    ensure!(row.version == x.version, stale());
    ensure!(!t.closed, blocked("discussion closed"));
    ensure!(row.id != t.answer, blocked("unmark answer before editing"));
    validate_body(&x.body)?;
    row.updated = now();
    row.body = x.body;
    ensure!(
        c.db.execute(
            "UPDATE forum_replies SET body=?,updated=?,version=version+1
         WHERE repo=? AND topic=? AND id=? AND version=?",
            params![row.body, row.updated, t.repo, t.id, row.id, row.version],
        )? == 1,
        stale()
    );
    row.version += 1;
    let event = reply_event(c, &t, "discussion.reply.updated", row.id)?;
    mentions(c, &t.repo, event, &row.body)?;
    Ok(row)
}

pub(crate) fn delete_forum_reply(c: &Ctx, x: ForumReplyDelete) -> R<Empty> {
    let repo = writable(c, &x.repo)?;
    let t = topic(c, &repo.id, x.topic)?;
    let row = reply(c, &t, x.id)?;
    ensure!(repo.role >= 2 || row.author == c.user, denied());
    ensure!(row.version == x.version, stale());
    ensure!(!t.closed, blocked("discussion closed"));
    ensure!(row.id != t.answer, blocked("unmark answer before deleting"));
    let used: bool = c.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM forum_replies WHERE repo=? AND topic=? AND reply_to=?)",
        params![t.repo, t.id, x.id],
        |r| r.get(0),
    )?;
    ensure!(!used, blocked("reply has children"));
    ensure!(
        c.db.execute(
            "DELETE FROM forum_replies WHERE repo=? AND topic=? AND id=? AND version=?",
            params![t.repo, t.id, x.id, x.version],
        )? == 1,
        stale()
    );
    let event = reply_event(c, &t, "discussion.reply.deleted", row.id)?;
    c.notify(&t.repo, event, &row.author)?;
    Ok(Empty {})
}
