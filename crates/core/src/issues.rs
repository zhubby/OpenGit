// [INPUT]: 仓库角色、工作项、历史导入、索引与时间线
// [OUTPUT]: Issue 和 MR 共用的防重用编号、批量评论附件、筛选、指派和通知，议题指派候选分页和按存在性校验的标签写入
// [POS]: 评审模块复用此处的版本和关联校验
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{activity, git, store::*};
fn put(c: &Ctx, repo: &str, kind: &str, key: &str, body: String, remove: bool) -> R<()> {
    ensure!(!key.trim().is_empty(), bad("name"));
    if remove {
        let used:bool=c.db.query_row(c.db.dialect("SELECT EXISTS(SELECT 1 FROM items i WHERE repo=?1 AND ((?2='label' AND EXISTS (SELECT 1 FROM json_each(i.body,'$.labels') WHERE value=?3)) OR (?2='milestone' AND json_extract(body,'$.milestone')=?3)))","SELECT EXISTS(SELECT 1 FROM items i WHERE repo=?1 AND ((?2='label' AND (body::jsonb->'labels') @> jsonb_build_array(?3)) OR (?2='milestone' AND body::jsonb->>'milestone'=?3)))"),params![repo,kind,key],|r|r.get(0))?;
        ensure!(!used, blocked("in use"));
        c.db.execute(
            "DELETE FROM metadata WHERE repo=? AND kind=? AND name=?",
            params![repo, kind, key],
        )?;
    } else {
        c.db.execute(
            "INSERT INTO metadata(repo,kind,name,body) VALUES(?,?,?,?) ON CONFLICT(repo,kind,name) DO UPDATE SET body=excluded.body",
            params![repo, kind, key, body],
        )?;
    }
    c.event(repo, kind, key, 0)?;
    Ok(())
}
pub fn put_label(c: &Ctx, mut x: Label) -> R<Label> {
    x.repo = c.repo(&x.repo, 2)?.id;
    if let Some(expected) = x.expected_exists.take() {
        let exists: bool = c.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM metadata WHERE repo=? AND kind='label' AND name=?)",
            params![x.repo, x.name],
            |row| row.get(0),
        )?;
        ensure!(!expected || exists, absent());
        ensure!(expected || !exists, stale());
    }
    put(c, &x.repo, "label", &x.name, encode(&x)?, x.remove)?;
    Ok(x)
}
pub fn put_milestone(c: &Ctx, mut x: Milestone) -> R<Milestone> {
    x.repo = c.repo(&x.repo, 2)?.id;
    put(c, &x.repo, "milestone", &x.name, encode(&x)?, x.remove)?;
    Ok(x)
}
pub fn list_metadata(c: &Ctx, x: Repo) -> R<Metadata> {
    let r = c.repo(&x.repo, 1)?;
    let sql = "SELECT body FROM metadata WHERE repo=? AND kind=? ORDER BY name";
    let templates = if crate::path_rules::has_rules(c, &r, "read")? {
        Vec::new()
    } else {
        opengit_git::templates(&git::path(c, &r)).unwrap_or_default()
    };
    Ok(Metadata {
        labels: jsons(c.db, sql, [&r.id, &"label"])?,
        milestones: jsons(c.db, sql, [&r.id, &"milestone"])?,
        templates,
    })
}
pub fn list_issue_assignees(c: &Ctx, x: IssueAssigneeQuery) -> R<IssueAssignees> {
    let repo = c.repo(&x.repo, 2)?;
    let query = x.query.trim().to_ascii_lowercase();
    ensure!(
        query.len() <= 80 && !query.contains(char::is_control),
        bad("query")
    );
    let after = if x.after.is_empty() {
        String::new()
    } else {
        name(&x.after)?
    };
    let size = limit(x.limit);
    let mut logins = crate::teams::readers(c, &repo, &query, &after, size + 1)?;
    let next_after = if logins.len() > size as usize {
        logins.pop();
        logins.last().cloned().unwrap_or_default()
    } else {
        String::new()
    };
    Ok(IssueAssignees { logins, next_after })
}
// 旧数据只有 assignee。读取时补齐名单，下一次写入时建立索引。
fn expand_assignee(item: &mut Item) {
    if item.assignees.is_empty() && !item.assignee.is_empty() {
        item.assignees.push(item.assignee.clone());
    }
}

// 讨论、时间线与评审只用工作项本身，避免重复授权并读取未返回的附件。
pub(crate) fn item_record(c: &Ctx, repo: &str, n: i64) -> R<Item> {
    let item: Item = decode(&c.db.query_row(
        "SELECT body FROM items WHERE repo=? AND number=?",
        params![repo, n],
        |r| r.get::<_, String>(0),
    )?)?;
    ensure!(
        item.repo == repo && item.number == n,
        Status::data_loss("invalid stored item")
    );
    Ok(item)
}
pub fn load(c: &Ctx, repo: &str, n: i64) -> R<Item> {
    let mut item = item_record(c, repo, n)?;
    expand_assignee(&mut item);
    crate::issue_attachments::attach_item(c, &mut item)?;
    Ok(item)
}
pub fn get_item(c: &Ctx, x: ItemKey) -> R<Item> {
    load(c, &c.repo(&x.repo, 1)?.id, x.number)
}
pub(crate) fn mentions(c: &Ctx, repo: &str, e: i64, body: &str) -> R<()> {
    for word in body
        .split_whitespace()
        .filter_map(|v| v.strip_prefix('@'))
        .take(64)
    {
        c.notify(repo, e, word.trim_end_matches([',', '.', '!', '，', '。']))?;
    }
    Ok(())
}
pub(crate) fn persist(c: &Ctx, x: &mut Item) -> R<()> {
    ensure!(
        !x.title.trim().is_empty() && x.title.len() < 512 && x.body.len() <= 65536,
        bad("title or body")
    );
    for (kind, key) in x
        .labels
        .iter()
        .map(|k| ("label", k))
        .chain(std::iter::once(("milestone", &x.milestone)).filter(|p| !p.1.is_empty()))
    {
        c.db.query_row(
            "SELECT 1 FROM metadata WHERE repo=? AND kind=? AND name=?",
            params![x.repo, kind, key],
            |_| Ok(()),
        )?;
    }
    x.version += 1;
    x.assignee = x.assignees.first().cloned().unwrap_or_default();
    c.db.execute(
        "INSERT INTO items(repo,number,body) VALUES(?,?,?) ON CONFLICT(repo,number) DO UPDATE SET body=excluded.body",
        params![x.repo, x.number, encode(x)?],
    )?;
    if x.kind == "issue" {
        if x.version > 1 {
            c.db.execute(
                "DELETE FROM assignees WHERE repo=? AND number=?",
                params![x.repo, x.number],
            )?;
        }
        for login in &x.assignees {
            c.db.execute(
                "INSERT INTO assignees(repo,number,login) VALUES(?,?,?)",
                params![x.repo, x.number, login],
            )?;
        }
    }
    c.db.execute(
        "DELETE FROM search WHERE repo=? AND number=?",
        params![x.repo, x.number],
    )?;
    c.db.execute(
        "INSERT INTO search VALUES(?,?,?)",
        params![x.repo, x.number, format!("{}\n{}", x.title, x.body)],
    )?;
    Ok(())
}

pub fn save(c: &Ctx, mut x: Item, action: &str) -> R<Item> {
    x.updated = now();
    persist(c, &mut x)?;
    let e = c.event(&x.repo, action, &x.title, x.number)?;
    for login in x
        .reviewers
        .iter()
        .chain(x.assignees.iter())
        .chain([&x.author])
    {
        c.notify(&x.repo, e, login)?;
    }
    mentions(c, &x.repo, e, &x.body)?;
    Ok(x)
}
fn validate_people(c: &Ctx, r: &Repository, x: &Item) -> R<()> {
    ensure!(
        x.labels.len() <= 64
            && x.reviewers.len() <= 32
            && x.assignees.len() <= 32
            && x.closes.len() <= 64,
        bad("too many associations")
    );
    let mut seen = std::collections::HashSet::new();
    for login in &x.assignees {
        ensure!(
            seen.insert(login) && !login.is_empty(),
            bad("invalid or duplicate assignee")
        );
        ensure!(
            crate::merge::role(c, r, login)? >= 1,
            bad("ineligible user")
        );
    }
    for login in x.reviewers.iter().filter(|s| !s.is_empty()) {
        ensure!(
            crate::merge::role(c, r, login)? >= 3,
            bad("ineligible user")
        );
    }
    Ok(())
}
// 单仓回退后保留已分配过的编号，外部链接和事件不能串到新的工作项。
pub(crate) fn next_number(db: &Connection, repo: &str) -> R<i64> {
    let maximum: i64 = db.query_row(
        "SELECT coalesce(max(number),0) FROM items WHERE repo=?",
        [&repo],
        |row| row.get(0),
    )?;
    let reserved = setting(db, &format!("last-item/{repo}"))
        .optional()?
        .map(|v| v.parse::<i64>())
        .transpose()?
        .unwrap_or(0);
    maximum
        .max(reserved)
        .checked_add(1)
        .ok_or_else(|| full().into())
}

pub fn create(c: &Ctx, mut x: NewItem, mr: bool) -> R<Item> {
    let r = c.repo(&x.repo, 1)?;
    ensure!(!r.archived, blocked("archived"));
    ensure!(
        r.role >= 2
            || (x.labels.is_empty()
                && x.assignee.is_empty()
                && x.assignees.is_empty()
                && x.milestone.is_empty()),
        denied()
    );
    if !x.template.is_empty() {
        let t = crate::code::read_code(
            c,
            CodeQuery {
                repo: r.id.clone(),
                revision: r.branch.clone(),
                action: "file".into(),
                path: format!(".github/ISSUE_TEMPLATE/{}", x.template),
                ..Default::default()
            },
        )?;
        x.body = format!("{}\n{}", String::from_utf8(t.data)?, x.body);
    }
    if !mr {
        ensure!(
            x.head.is_empty()
                && x.base.is_empty()
                && !x.draft
                && x.reviewers.is_empty()
                && x.closes.is_empty(),
            bad("MR fields")
        );
    }
    for n in &x.closes {
        ensure!(load(c, &r.id, *n)?.kind == "issue", bad("issue required"));
    }
    let n = next_number(c.db, &r.id)?;
    ensure!(
        x.assignees.is_empty() || (!mr && x.assignee.is_empty()),
        bad("use assignees alone on issues")
    );
    if !x.assignee.is_empty() {
        x.assignees.push(x.assignee);
    }
    let item = Item {
        repo: r.id.clone(),
        number: n,
        title: x.title,
        body: x.body,
        kind: if mr { "mr" } else { "issue" }.into(),
        state: "open".into(),
        assignees: x.assignees,
        labels: x.labels,
        milestone: x.milestone,
        head: x.head,
        base: x.base,
        draft: x.draft,
        reviewers: x.reviewers,
        closes: x.closes,
        author: c.user.clone(),
        created: now(),
        ..Default::default()
    };
    validate_people(c, &r, &item)?;
    let attachment_ids = x.attachment_ids.clone();
    let mut saved = save(c, item, if mr { "mr.created" } else { "issue.created" })?;
    crate::issue_attachments::bind_item(c, &saved.repo, saved.number, 0, &attachment_ids)?;
    crate::issue_attachments::attach_item(c, &mut saved)?;
    Ok(saved)
}
pub fn create_issue(c: &Ctx, x: NewItem) -> R<Item> {
    create(c, x, false)
}
pub fn set_assignees(c: &Ctx, x: Assignment) -> R<Item> {
    let r = c.repo(&x.repo, 2)?;
    let mut item = load(c, &r.id, x.number)?;
    ensure!(item.kind == "issue", bad("issue required"));
    ensure!(item.version == x.version, stale());
    item.assignees = x.assignees;
    validate_people(c, &r, &item)?;
    save(c, item, "issue.assigned")
}
pub fn update_item(c: &Ctx, x: EditItem) -> R<Item> {
    let r = c.repo(&x.repo, 1)?;
    let mut i = load(c, &r.id, x.number)?;
    ensure!(i.author == c.user || r.role >= 2, denied());
    crate::history::ensure_live_mr(&i)?;
    ensure!(!r.archived && i.state != "merged", blocked("read-only"));
    ensure!(i.version == x.version, stale());
    if x.labels.is_some() || x.assignee.is_some() || x.milestone.is_some() {
        ensure!(r.role >= 2, denied());
    }
    if x.reviewers.is_some() || x.draft.is_some() {
        ensure!(i.kind == "mr" && r.role >= 3, denied());
    }
    if let Some(v) = x.title {
        i.title = v;
    }
    if let Some(v) = x.body {
        i.body = v;
    }
    if let Some(v) = x.state {
        ensure!(matches!(v.as_str(), "open" | "closed"), bad("state"));
        if v == "open" && i.kind == "mr" {
            ensure!(r.role >= 3, denied());
            crate::merge::heads(c, &r, &i)?;
        }
        i.state = v;
    }
    if let Some(v) = x.assignee {
        i.assignees = if v.is_empty() { Vec::new() } else { vec![v] };
    }
    if let Some(v) = x.labels {
        i.labels = v.values;
    }
    if let Some(v) = x.milestone {
        i.milestone = v;
    }
    if let Some(v) = x.reviewers {
        i.reviewers = v.values;
    }
    if let Some(v) = x.draft {
        i.draft = v;
    }
    let attachment_ids = x.attachment_ids.map(|value| value.values);
    validate_people(c, &r, &i)?;
    let mut saved = save(c, i, "item.updated")?;
    if let Some(ids) = attachment_ids {
        crate::issue_attachments::replace_issue_attachments(c, &saved.repo, saved.number, &ids)?;
    }
    crate::issue_attachments::attach_item(c, &mut saved)?;
    Ok(saved)
}
pub fn list_items(c: &Ctx, x: Filter) -> R<Items> {
    let r = c.repo(&x.repo, 1)?;
    ensure!(x.query.len() < 512, bad("query"));
    let mut items=jsons(c.db,c.db.dialect("SELECT body FROM items WHERE repo=?1 AND number>?2
 AND (?3='' OR json_extract(body,'$.kind')=?3)
 AND (?4='' OR json_extract(body,'$.state')=?4)
 AND (?5='' OR json_extract(body,'$.author')=?5)
 AND (?6='' OR json_extract(body,'$.assignee')=?6
     OR EXISTS(SELECT 1 FROM assignees a WHERE a.repo=items.repo AND a.number=items.number AND a.login=?6))
 AND (?7='' OR EXISTS(SELECT 1 FROM json_each(body,'$.labels') WHERE value=?7))
 AND (?8='' OR json_extract(body,'$.milestone')=?8)
 AND (?9='' OR CASE WHEN length(?9)<3 THEN instr(lower(json_extract(body,'$.title')||char(10)||json_extract(body,'$.body')),lower(?9))>0 ELSE number IN(SELECT number FROM search WHERE repo=?1 AND search MATCH ?10) END)
 ORDER BY number LIMIT ?11",
    "SELECT body FROM items WHERE repo=?1 AND number>?2
    AND (?3='' OR body::jsonb->>'kind'=?3) AND (?4='' OR body::jsonb->>'state'=?4)
    AND (?5='' OR body::jsonb->>'author'=?5) AND (?6='' OR body::jsonb->>'assignee'=?6
        OR EXISTS(SELECT 1 FROM assignees a WHERE a.repo=items.repo AND a.number=items.number AND a.login=?6))
    AND (?7='' OR (body::jsonb->'labels') @> jsonb_build_array(?7))
    AND (?8='' OR body::jsonb->>'milestone'=?8)
    AND (?9='' OR number IN (SELECT number FROM search WHERE repo=?1 AND strpos(lower(content),lower(?9))>0))
    ORDER BY number LIMIT ?11"),params![r.id,x.after,x.kind,x.state,x.author,x.assignee,x.label,x.milestone,x.query,format!("\"{}\"",x.query.replace('"',"\"\"")),limit(x.limit)])?;
    for item in &mut items {
        expand_assignee(item);
    }
    Ok(Items { items })
}
pub fn comment(c: &Ctx, mut x: Discussion) -> R<Discussion> {
    let r = c.repo(&x.repo, 1)?;
    ensure!(!r.archived, blocked("archived"));
    x.repo = r.id.clone();
    let mut parent = String::new();
    if x.number > 0 {
        parent = item_record(c, &r.id, x.number)?.author;
    } else {
        ensure!(!x.oid.is_empty(), bad("commit required"));
    }
    if x.id != 0 {
        let mut old: Discussion = decode(&c.db.query_row(
            "SELECT body FROM comments WHERE repo=? AND number=? AND id=?",
            params![r.id, x.number, x.id],
            |r| r.get::<_, String>(0),
        )?)?;
        if let Some(v) = x.resolve {
            ensure!(r.role >= 3 || old.author == c.user, denied());
            old.resolved = v;
        } else {
            ensure!(old.author == c.user, denied());
            old.body = x.body;
            old.edit = true;
        }
        x = old;
    } else {
        if x.reply_to != 0 {
            c.db.query_row(
                "SELECT 1 FROM comments WHERE id=? AND repo=? AND number=?",
                params![x.reply_to, r.id, x.number],
                |_| Ok(()),
            )?;
        }
        if !x.path.is_empty() {
            ensure!(
                x.line > 0 && !x.oid.is_empty(),
                bad("line and oid required")
            );
        }
        if !x.oid.is_empty() {
            x.oid = git::resolve(&git::path(c, &r), &x.oid)?;
        }
        x.author = c.user.clone();
        x.created = now();
        x.resolved = false;
        x.outdated = false;
        x.edit = false;
        x.resolve = None;
        x.id = c.db.query_row(
            "INSERT INTO comments(repo,number) VALUES(?,?) RETURNING id",
            params![r.id, x.number],
            |r| r.get(0),
        )?;
        crate::issue_attachments::bind_item(c, &r.id, x.number, x.id, &x.attachment_ids)?;
    }
    ensure!(
        !x.body.trim().is_empty() && x.body.len() <= 65536,
        bad("comment body")
    );
    c.db.execute(
        "UPDATE comments SET body=? WHERE id=?",
        params![encode(&x)?, x.id],
    )?;
    let event = c.event(&r.id, "comment", &x.id.to_string(), x.number)?;
    c.notify(&r.id, event, &parent)?;
    mentions(c, &r.id, event, &x.body)?;
    crate::issue_attachments::attach_comment(c, &mut x)?;
    Ok(x)
}

/// Resolve or reopen an existing discussion through an explicit RPC surface.
/// Keeping this path separate from ordinary comment edits prevents clients
/// from accidentally treating a resolution change as a body mutation.
pub fn resolve_discussion(c: &Ctx, mut x: Discussion) -> R<Discussion> {
    ensure!(
        x.number > 0 && x.id > 0 && x.resolve.is_some(),
        bad("discussion resolution")
    );
    let r = c.repo(&x.repo, 1)?;
    x.repo = r.id;
    let encoded =
        c.db.query_row(
            "SELECT body FROM comments WHERE repo=? AND number=? AND id=?",
            params![x.repo, x.number, x.id],
            |row| row.get::<_, String>(0),
        )
        .map_err(|_| absent())?;
    let old: Discussion = decode(&encoded)?;
    x.body = old.body;
    comment(c, x)
}

/// Delete an issue or merge-request comment. Authors may remove their own
/// comments, while maintainers and owners may remove any comment in the
/// repository. The event remains in the audit stream after the body is gone.
pub fn delete_comment(c: &Ctx, x: Discussion) -> R<Empty> {
    let r = c.repo(&x.repo, 1)?;
    ensure!(!r.archived, blocked("archived"));
    ensure!(x.id > 0 && x.number >= 0, bad("comment id"));
    let old: Discussion = decode(&c.db.query_row(
        "SELECT body FROM comments WHERE repo=? AND id=?",
        params![r.id, x.id],
        |row| row.get::<_, String>(0),
    )?)?;
    ensure!(x.number == 0 || old.number == x.number, absent());
    ensure!(old.author == c.user || r.role >= 4, denied());
    let has_replies: bool = c.db.query_row(
        c.db.dialect(
            "SELECT EXISTS(SELECT 1 FROM comments WHERE repo=? AND json_extract(body,'$.reply_to')=?)",
            "SELECT EXISTS(SELECT 1 FROM comments WHERE repo=? AND (body::jsonb->>'reply_to')::bigint=?)",
        ),
        params![r.id, x.id],
        |row| row.get(0),
    )?;
    ensure!(!has_replies, blocked("comment has replies"));
    ensure!(
        c.db.execute(
            "DELETE FROM comments WHERE repo=? AND id=?",
            params![r.id, x.id],
        )? == 1,
        absent()
    );
    let event = c.event(&r.id, "comment.deleted", &x.id.to_string(), old.number)?;
    c.notify(&r.id, event, &old.author)?;
    Ok(Empty {})
}
pub fn list_comments(c: &Ctx, x: ItemKey) -> R<Discussions> {
    let r = c.repo(&x.repo, 1)?;
    let mut comments: Vec<Discussion> = jsons(
        c.db,
        "SELECT body FROM comments WHERE repo=? AND number=? ORDER BY id",
        params![r.id, x.number],
    )?;
    if x.number > 0 {
        let item = item_record(c, &r.id, x.number)?;
        if item.kind == "mr" {
            let head = crate::merge::heads(c, &r, &item)
                .map(|v| v.0)
                .unwrap_or_default();
            for row in &mut comments {
                row.outdated = !row.oid.is_empty() && row.oid != head;
            }
        }
    }
    for batch in comments.chunks_mut(200) {
        crate::issue_attachments::attach_comments(c, &r, x.number, batch)?;
    }
    Ok(Discussions { comments })
}
pub fn timeline(c: &Ctx, x: ItemKey) -> R<Events> {
    let r = c.repo(&x.repo, 1)?;
    item_record(c, &r.id, x.number)?;
    activity::events(c, &r.id, x.number, 0, 200)
}
