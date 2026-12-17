// [INPUT]: 仓库角色、工作项、索引与时间线
// [OUTPUT]: Issue 和 MR 共用的编号、评论、筛选和通知
// [POS]: 评审模块复用此处的版本和关联校验
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{activity, git, store::*};
fn put(c: &Ctx, repo: &str, kind: &str, key: &str, body: String, remove: bool) -> R<()> {
    ensure!(!key.trim().is_empty(), bad("name"));
    if remove {
        let used:bool=c.db.query_row("SELECT EXISTS(SELECT 1 FROM items i WHERE repo=?1 AND ((?2='label' AND EXISTS (SELECT 1 FROM json_each(i.body,'$.labels') WHERE value=?3)) OR (?2='milestone' AND json_extract(body,'$.milestone')=?3)))",params![repo,kind,key],|r|r.get(0))?;
        ensure!(!used, blocked("in use"));
        c.db.execute(
            "DELETE FROM metadata WHERE repo=? AND kind=? AND name=?",
            params![repo, kind, key],
        )?;
    } else {
        c.db.execute(
            "INSERT OR REPLACE INTO metadata VALUES(?,?,?,?)",
            params![repo, kind, key, body],
        )?;
    }
    c.event(repo, kind, key, 0)?;
    Ok(())
}
pub fn put_label(c: &Ctx, mut x: Label) -> R<Label> {
    x.repo = c.repo(&x.repo, 2)?.id;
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
    let templates = git::run(
        &git::path(c, &r),
        &[
            "ls-tree",
            "-r",
            "--name-only",
            "HEAD",
            "--",
            ".github/ISSUE_TEMPLATE",
        ],
    )
    .unwrap_or_default()
    .lines()
    .filter_map(|path| path.strip_prefix(".github/ISSUE_TEMPLATE/"))
    .map(str::to_owned)
    .collect();
    Ok(Metadata {
        labels: jsons(c.db, sql, [&r.id, "label"])?,
        milestones: jsons(c.db, sql, [&r.id, "milestone"])?,
        templates,
    })
}
pub fn load(c: &Ctx, repo: &str, n: i64) -> R<Item> {
    Ok(decode(&c.db.query_row(
        "SELECT body FROM items WHERE repo=? AND number=?",
        params![repo, n],
        |r| r.get::<_, String>(0),
    )?)?)
}
pub fn get_item(c: &Ctx, x: ItemKey) -> R<Item> {
    load(c, &c.repo(&x.repo, 1)?.id, x.number)
}
fn mentions(c: &Ctx, repo: &str, e: i64, body: &str) -> R<()> {
    for word in body
        .split_whitespace()
        .filter_map(|v| v.strip_prefix('@'))
        .take(64)
    {
        c.notify(repo, e, word.trim_end_matches([',', '.', '!', '，', '。']))?;
    }
    Ok(())
}
pub fn save(c: &Ctx, mut x: Item, action: &str) -> R<Item> {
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
    x.updated = now();
    c.db.execute(
        "INSERT INTO items VALUES(?,?,?) ON CONFLICT(repo,number) DO UPDATE SET body=excluded.body",
        params![x.repo, x.number, encode(&x)?],
    )?;
    c.db.execute(
        "DELETE FROM search WHERE repo=? AND number=?",
        params![x.repo, x.number],
    )?;
    c.db.execute(
        "INSERT INTO search VALUES(?,?,?)",
        params![x.repo, x.number, format!("{}\n{}", x.title, x.body)],
    )?;
    let e = c.event(&x.repo, action, &x.title, x.number)?;
    for login in x.reviewers.iter().chain([&x.assignee, &x.author]) {
        c.notify(&x.repo, e, login)?;
    }
    mentions(c, &x.repo, e, &x.body)?;
    Ok(x)
}
fn validate_people(c: &Ctx, r: &Repository, x: &Item) -> R<()> {
    ensure!(
        x.labels.len() <= 64 && x.reviewers.len() <= 32 && x.closes.len() <= 64,
        bad("too many associations")
    );
    for login in x
        .reviewers
        .iter()
        .chain([&x.assignee])
        .filter(|s| !s.is_empty())
    {
        ensure!(
            crate::merge::role(c, r, login)? >= if x.reviewers.contains(login) { 3 } else { 1 },
            bad("ineligible user")
        );
    }
    Ok(())
}
pub fn create(c: &Ctx, mut x: NewItem, mr: bool) -> R<Item> {
    let r = c.repo(&x.repo, if mr { 3 } else { 1 })?;
    ensure!(!r.archived, blocked("archived"));
    ensure!(
        r.role >= 2 || (x.labels.is_empty() && x.assignee.is_empty() && x.milestone.is_empty()),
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
    let n = c.db.query_row(
        "SELECT coalesce(max(number),0)+1 FROM items WHERE repo=?",
        [&r.id],
        |row| row.get(0),
    )?;
    let item = Item {
        repo: r.id.clone(),
        number: n,
        title: x.title,
        body: x.body,
        kind: if mr { "mr" } else { "issue" }.into(),
        state: "open".into(),
        assignee: x.assignee,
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
    save(c, item, if mr { "mr.created" } else { "issue.created" })
}
pub fn create_issue(c: &Ctx, x: NewItem) -> R<Item> {
    create(c, x, false)
}
pub fn update_item(c: &Ctx, x: EditItem) -> R<Item> {
    let r = c.repo(&x.repo, 1)?;
    let mut i = load(c, &r.id, x.number)?;
    ensure!(i.author == c.user || r.role >= 2, denied());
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
        i.assignee = v;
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
    validate_people(c, &r, &i)?;
    save(c, i, "item.updated")
}
pub fn list_items(c: &Ctx, x: Filter) -> R<Items> {
    let r = c.repo(&x.repo, 1)?;
    ensure!(x.query.len() < 512, bad("query"));
    let items=jsons(c.db,"SELECT body FROM items WHERE repo=?1 AND number>?2
 AND (?3='' OR json_extract(body,'$.kind')=?3)
 AND (?4='' OR json_extract(body,'$.state')=?4)
 AND (?5='' OR json_extract(body,'$.author')=?5)
 AND (?6='' OR json_extract(body,'$.assignee')=?6)
 AND (?7='' OR EXISTS(SELECT 1 FROM json_each(body,'$.labels') WHERE value=?7))
 AND (?8='' OR json_extract(body,'$.milestone')=?8)
 AND (CASE WHEN length(?9)<3 THEN instr(lower(json_extract(body,'$.title')||char(10)||json_extract(body,'$.body')),lower(?9))>0 ELSE number IN(SELECT number FROM search WHERE repo=?1 AND search MATCH ?10) END)
 ORDER BY number LIMIT ?11",params![r.id,x.after,x.kind,x.state,x.author,x.assignee,x.label,x.milestone,x.query,format!("\"{}\"",x.query.replace('"',"\"\"")),limit(x.limit)])?;
    Ok(Items { items })
}
pub fn comment(c: &Ctx, mut x: Discussion) -> R<Discussion> {
    let r = c.repo(&x.repo, 1)?;
    ensure!(!r.archived, blocked("archived"));
    x.repo = r.id.clone();
    let mut parent = String::new();
    if x.number > 0 {
        parent = load(c, &r.id, x.number)?.author;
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
        c.db.execute(
            "INSERT INTO comments(repo,number) VALUES(?,?)",
            params![r.id, x.number],
        )?;
        x.id = c.db.last_insert_rowid();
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
    Ok(x)
}
pub fn list_comments(c: &Ctx, x: ItemKey) -> R<Discussions> {
    let r = c.repo(&x.repo, 1)?;
    let mut comments: Vec<Discussion> = jsons(
        c.db,
        "SELECT body FROM comments WHERE repo=? AND number=? ORDER BY id",
        params![r.id, x.number],
    )?;
    if x.number > 0 {
        let item = load(c, &r.id, x.number)?;
        if item.kind == "mr" {
            let head = git::exact(&git::path(c, &r), &format!("refs/heads/{}", item.head))
                .unwrap_or_default();
            for row in &mut comments {
                row.outdated = !row.oid.is_empty() && row.oid != head;
            }
        }
    }
    Ok(Discussions { comments })
}
pub fn timeline(c: &Ctx, x: ItemKey) -> R<Events> {
    let r = c.repo(&x.repo, 1)?;
    load(c, &r.id, x.number)?;
    activity::events(c, &r.id, x.number, 0, 200)
}
