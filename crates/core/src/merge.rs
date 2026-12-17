// [INPUT]: 工作项、提交快照、评审、分支规则及检查记录
// [OUTPUT]: MR 准入、评审快照、队列分批轮询与失败隔离、历史 MR 和历史编号保留与恢复前审批隔离、合并、补记与检查上报
// [POS]: 合并前验证两端引用，失败保留源分支
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{git, issues, store::*};
pub fn role(c: &Ctx, r: &Repository, user: &str) -> R<i64> {
    if !c.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM principals WHERE kind='user' AND NOT disabled AND name=?)",
        [&user],
        |r| r.get::<_, bool>(0),
    )? {
        return Ok(0);
    }
    let actor = Ctx {
        user: user.into(),
        cap: 5,
        ..auth(c.db, c.root, "")?
    };
    let mut r = r.clone();
    actor.access(&mut r)?;
    Ok(r.role)
}
fn branch(key: &str) -> String {
    format!("refs/heads/{key}")
}
pub fn heads(c: &Ctx, r: &Repository, i: &Item) -> R<(String, String)> {
    crate::history::ensure_live_mr(i)?;
    ensure!(
        i.kind == "mr" && i.head != i.base,
        bad("distinct MR branches required")
    );
    let dir = git::path(c, r);
    Ok((
        if i.head.contains(':') {
            c.db.query_row("SELECT head FROM mr_versions WHERE repo=? AND number=? ORDER BY version DESC LIMIT 1",params![r.id,i.number],|r|r.get(0))?
        } else {
            git::exact(&dir, &branch(&i.head))?
        },
        git::exact(&dir, &branch(&i.base))?,
    ))
}
pub fn create_merge_request(c: &Ctx, x: NewItem) -> R<Item> {
    let r = c.repo(&x.repo, 3)?;
    let item = issues::create(c, x, true)?;
    let (head, base) = heads(c, &r, &item)?;
    let dir = git::path(c, &r);
    ensure!(
        opengit_git::has_changes(&dir, &base, &head)?,
        blocked("no changes")
    );
    record(c, &r, &item, head, base)?;
    Ok(item)
}
pub(crate) fn record(c: &Ctx, r: &Repository, i: &Item, head: String, base: String) -> R<()> {
    let dir = git::path(c, r);
    let bare = git2::Repository::open_bare(&dir)?;
    let Ok(ancestor) = bare.merge_base(head.parse()?, base.parse()?) else {
        return Err(blocked("unrelated histories"));
    };
    let version: i64 = c.db.query_row(
        "SELECT coalesce(max(version),0)+1 FROM mr_versions WHERE repo=? AND number=?",
        params![r.id, i.number],
        |row| row.get(0),
    )?;
    for oid in [&head, &base] {
        opengit_git::pin(&dir, i.number, oid)?;
    }
    c.db.execute(
        "INSERT INTO mr_versions VALUES(?,?,?,?,?,?)",
        params![r.id, i.number, version, head, base, ancestor.to_string()],
    )?;
    Ok(())
}
pub(crate) fn snapshot_changes(
    c: &Ctx,
    r: &Repository,
    changes: &[git::Change],
    merged: i64,
) -> R<()> {
    let keys = changes
        .iter()
        .filter_map(|v| v.key.strip_prefix("refs/heads/"))
        .collect::<std::collections::HashSet<_>>();
    if keys.is_empty() {
        return Ok(());
    }
    let sql=c.db.dialect("SELECT body FROM items WHERE repo=? AND body ->> 'kind'='mr' AND body ->> 'state'='open'","SELECT body FROM items WHERE repo=? AND body::jsonb ->> 'kind'='mr' AND body::jsonb ->> 'state'='open'");
    for item in jsons::<Item, _>(c.db, sql, [&r.id])? {
        if item.number != merged
            && (keys.contains(item.head.as_str()) || keys.contains(item.base.as_str()))
            && let Ok((head, base)) = heads(c, r, &item)
        {
            let bare = git2::Repository::open_bare(git::path(c, r))?;
            if bare.merge_base(head.parse()?, base.parse()?).is_ok() {
                record(c, r, &item, head, base)?;
            }
        }
    }
    Ok(())
}
pub(crate) fn merge_version(row: &Row<'_>) -> R<MergeVersion> {
    Ok(MergeVersion {
        version: row.get(0)?,
        head: row.get(1)?,
        base: row.get(2)?,
        ancestor: row.get(3)?,
    })
}
pub fn list_merge_versions(c: &Ctx, x: ItemKey) -> R<MergeVersions> {
    let r = c.repo(&x.repo, 1)?;
    let item = issues::load(c, &r.id, x.number)?;
    ensure!(item.kind == "mr", bad("MR required"));
    let versions = list(
        c.db,
        "SELECT version,head,base,ancestor FROM mr_versions WHERE repo=? AND number=? ORDER BY version",
        params![r.id, x.number],
        merge_version,
    )?;
    Ok(MergeVersions { versions })
}

pub(crate) use crate::review_history::list_review_history;

// 历史导入映射使用全局评审 ID。SQLite 的隐式 rowid 在级联删除后会复用，
// 先保留已分配上界，保证同代次的另一份备份仍可按原 ID 写回。
pub(crate) fn reserve_review_ids(db: &Connection) -> R<()> {
    if !db.postgres() {
        db.execute_batch(
            "INSERT INTO settings(key,value) VALUES('last-review', (SELECT coalesce(max(rowid),0) FROM reviews))
             ON CONFLICT(key) DO UPDATE SET value=max(CAST(value AS INTEGER),CAST(excluded.value AS INTEGER))"
        )?;
    }
    Ok(())
}

pub(crate) fn insert_review(db: &Connection, review: &Decision) -> R<i64> {
    db.query_row(
        db.dialect(
            "INSERT INTO reviews(repo,number,body,rowid) VALUES(?,?,?,
             max(coalesce((SELECT max(rowid) FROM reviews),0),
                 coalesce((SELECT CAST(value AS INTEGER) FROM settings WHERE key='last-review'),0))+1)
             RETURNING rowid",
            "INSERT INTO reviews(repo,number,body) VALUES(?,?,?) RETURNING rowid",
        ),
        params![review.repo, review.number, encode(review)?],
        |row| row.get(0),
    )
}

pub fn review(c: &Ctx, mut x: Decision) -> R<Decision> {
    let r = c.repo(&x.repo, 3)?;
    let i = issues::load(c, &r.id, x.number)?;
    ensure!(
        i.state == "open" && !i.draft,
        blocked("not ready for review")
    );
    let (head, _) = heads(c, &r, &i)?;
    ensure!(x.head == head, stale());
    ensure!(
        matches!(x.verdict.as_str(), "approve" | "comment" | "changes"),
        bad("verdict")
    );
    ensure!(x.verdict == "comment" || c.user != i.author, denied());
    opengit_git::pin(&git::path(c, &r), i.number, &head)?;
    x.reviewer = c.user.clone();
    x.repo = r.id;
    x.created = now();
    insert_review(c.db, &x)?;
    let e = c.event(&x.repo, "review", &x.verdict, x.number)?;
    c.notify(&x.repo, e, &i.author)?;
    Ok(x)
}
pub fn list_reviews(c: &Ctx, x: ItemKey) -> R<Decisions> {
    let r = c.repo(&x.repo, 1)?;
    Ok(Decisions {
        reviews: jsons(
            c.db,
            "SELECT body FROM reviews WHERE repo=? AND number=? ORDER BY rowid",
            params![r.id, x.number],
        )?,
    })
}
pub fn report_check(c: &Ctx, mut x: Check) -> R<Check> {
    let r = c.repo(&x.repo, 1)?;
    ensure!(c.service && !r.archived, denied());
    x.repo = r.id.clone();
    x.issuer = c.token.clone();
    x.name = name(&x.name)?;
    ensure!(
        git::oid(&x.oid)
            && x.run > 0
            && matches!(
                x.status.as_str(),
                "queued" | "running" | "success" | "failure" | "cancelled"
            ),
        bad("check")
    );
    git::resolve(&git::path(c, &r), &x.oid)?;
    if let Some(body) =
        c.db.query_row(
            "SELECT body FROM checks WHERE repo=? AND oid=? AND issuer=? AND name=?",
            params![x.repo, x.oid, x.issuer, x.name],
            |r| r.get::<_, String>(0),
        )
        .optional()?
    {
        let old: Check = decode(&body)?;
        if old == x {
            return Ok(x);
        }
        ensure!(
            x.run > old.run
                || (x.run == old.run
                    && (old.status == "queued" || old.status == "running" && x.status != "queued")),
            stale()
        );
    }
    c.db.execute(
        "INSERT INTO checks(repo,oid,issuer,name,body) VALUES(?,?,?,?,?) ON CONFLICT(repo,oid,issuer,name) DO UPDATE SET body=excluded.body",
        params![x.repo, x.oid, x.issuer, x.name, encode(&x)?],
    )?;
    c.event(
        &x.repo,
        "check",
        &format!("{}/{} {} {}", x.issuer, x.name, x.oid, x.status),
        0,
    )?;
    Ok(x)
}
pub fn list_checks(c: &Ctx, x: CodeQuery) -> R<Checks> {
    let r = c.repo(&x.repo, 1)?;
    let oid = git::resolve(&git::path(c, &r), &x.revision)?;
    Ok(Checks {
        checks: jsons(
            c.db,
            "SELECT body FROM checks WHERE repo=? AND oid=?",
            params![r.id, oid],
        )?,
    })
}
// 准入检查只保留最新有效表态。两种数据库都按主键分批取正文，
// 避免队列反复把同一 MR 的全部历史加载到内存。
fn unresolved(c: &Ctx, repo: &str, number: i64, head: &str) -> R<bool> {
    let mut after = 0_i64;
    loop {
        let rows = list(
            c.db,
            "SELECT id,body FROM comments WHERE repo=? AND number=? AND id>? ORDER BY id LIMIT 4",
            params![repo, number, after],
            |r| {
                let v: Discussion = decode(&r.get::<_, String>(1)?)?;
                Ok((
                    r.get::<_, i64>(0)?,
                    !v.path.is_empty() && !v.resolved && (v.oid.is_empty() || v.oid == head),
                ))
            },
        )?;
        if rows.iter().any(|row| row.1) {
            return Ok(true);
        }
        if rows.len() < 4 {
            return Ok(false);
        }
        after = rows[3].0;
    }
}

fn evaluate(c: &Ctx, r: &Repository, i: &Item) -> R<Eligibility> {
    let (head, base) = heads(c, r, i)?;
    let mut out = Eligibility {
        head: head.clone(),
        base: base.clone(),
        ..Default::default()
    };
    if i.state != "open" || i.draft || r.archived {
        out.reasons.push("not open or draft".into());
    }
    let dir = git::path(c, r);
    if !opengit_git::has_changes(&dir, &base, &head)? {
        out.reasons.push("no changes".into());
    }
    if opengit_git::merge(&dir, &base, &head, None).is_err() {
        out.reasons.push("conflict".into());
    }
    let mut seen = std::collections::HashSet::new();
    let mut approved = std::collections::HashSet::new();
    // 还原历史评审仅供阅读。重新批准必须在恢复之后写入。
    let cutoff = setting(c.db, &format!("restored-review/{}", r.id))
        .optional()?
        .map(|v| v.parse::<i64>())
        .transpose()?
        .unwrap_or(0);
    let mut before = i64::MAX;
    loop {
        let reviews = list(
            c.db,
            "SELECT rowid,body FROM reviews WHERE repo=? AND number=? AND rowid>? AND rowid<=? ORDER BY rowid DESC LIMIT 4",
            params![r.id, i.number, cutoff, before],
            |row| {
                let mut v: Decision = decode(&row.get::<_, String>(1)?)?;
                v.body = String::new();
                Ok((row.get::<_, i64>(0)?, v))
            },
        )?;
        let done = reviews.len() < 4;
        for (id, v) in reviews {
            before = id - 1;
            if v.head != head
                || v.verdict == "comment"
                || !seen.insert(v.reviewer.clone())
                || role(c, r, &v.reviewer)? < 3
            {
                continue;
            }
            if v.verdict == "approve" {
                approved.insert(v.reviewer);
                out.approvals += 1;
            } else {
                out.reasons.push("changes requested".into());
            }
        }
        if done {
            break;
        }
    }
    if i.base == r.branch {
        let rules = r.rules.as_ref().unwrap();
        if out.approvals < rules.approvals {
            out.reasons.push("approval required".into());
        }
        if rules.resolve_threads && unresolved(c, &r.id, i.number, &head)? {
            out.reasons.push("unresolved threads".into());
        }
        crate::policy::check_status(c, r, &rules.checks, &head, &mut out.reasons)?;
    }
    crate::policy::restrict(c, r, i, &approved, &mut out)?;
    Ok(out)
}
pub fn merge_status(c: &Ctx, x: ItemKey) -> R<Eligibility> {
    let r = c.repo(&x.repo, 1)?;
    evaluate(c, &r, &issues::load(c, &r.id, x.number)?)
}
pub fn merge(c: &Ctx, x: MergeSpec) -> R<Item> {
    let method = if x.squash { "squash" } else { "merge" };
    perform(c, x, method)
}
fn perform(c: &Ctx, x: MergeSpec, method: &str) -> R<Item> {
    let r = c.repo(&x.repo, 4)?;
    let i = issues::load(c, &r.id, x.number)?;
    let result = evaluate(c, &r, &i)?;
    ensure!(result.head == x.head && result.base == x.base, stale());
    ensure!(
        result.reasons.is_empty(),
        blocked(&result.reasons.join(", "))
    );
    let dir = git::path(c, &r);
    let commit = if let Some(oid) = crate::policy::checked_commit(c, &r, &i, &x.head, &x.base)? {
        ensure!(
            method == "merge",
            blocked("merge preview requires merge commit")
        );
        oid
    } else if matches!(method, "ff" | "rebase") {
        opengit_git::linear_merge(&dir, &x.base, &x.head, method == "ff")
            .map_err(|_| blocked("linear merge impossible"))?
    } else {
        opengit_git::merge(&dir, &x.base, &x.head, Some((&i.title, method == "squash")))?
    };
    let source = branch(&i.head);
    git::update(
        c,
        &r,
        git::Change {
            key: branch(&i.base),
            old: x.base,
            new: commit,
        },
        i.number,
        (!i.head.contains(':')).then_some((&source, &x.head)),
    )?;
    issues::load(c, &r.id, x.number)
}
pub fn complete(c: &Ctx, r: &Repository, n: i64, oid: &str) -> R<()> {
    let mut i = issues::load(c, &r.id, n)?;
    dequeue(c, &r.id, n)?;
    i.state = "merged".into();
    i.merged_oid = oid.into();
    if i.base == r.branch {
        for num in &i.closes {
            let mut related = issues::load(c, &r.id, *num)?;
            if related.state == "open" {
                related.state = "closed".into();
                issues::save(c, related, "issue.closed")?;
            }
        }
    }
    issues::save(c, i, "mr.merged")?;
    Ok(())
}

pub fn merge_with(c: &Ctx, plan: MergePlan) -> R<Item> {
    let spec = plan.spec.ok_or_else(|| bad("merge spec"))?;
    ensure!(
        matches!(plan.method.as_str(), "merge" | "squash" | "rebase" | "ff"),
        bad("method")
    );
    if !plan.enqueue {
        return perform(c, spec, &plan.method);
    }
    let r = c.repo(&spec.repo, 4)?;
    let i = issues::load(c, &r.id, spec.number)?;
    ensure!(i.state == "open" && !i.draft, blocked("not ready"));
    let (head, base) = heads(c, &r, &i)?;
    ensure!(head == spec.head && base == spec.base, stale());
    c.db.execute(
        "INSERT INTO merge_queue VALUES(?,?,?,?,?,?)",
        params![r.id, i.number, c.token, plan.method, head, now()],
    )?;
    c.event(&r.id, "merge.queued", &plan.method, i.number)?;
    Ok(i)
}
pub(crate) fn dequeue(c: &Ctx, repo: &str, n: i64) -> R<usize> {
    c.db.execute(
        "DELETE FROM merge_queue WHERE repo=? AND number=?",
        params![repo, n],
    )
}
pub fn cancel_merge(c: &Ctx, x: ItemKey) -> R<Empty> {
    let r = c.repo(&x.repo, 4)?;
    ensure!(dequeue(c, &r.id, x.number)? == 1, absent());
    c.event(&r.id, "merge.cancelled", "", x.number)?;
    Ok(Empty {})
}

// 轮次上界避免持续追加时永久跳过已经就绪的旧请求。游标只用于调度，
// 进程重启后从头扫描。每次执行都在独立事务中重新读取当前排队记录。
type Position = (i64, String, i64);

fn queue_page(c: &Ctx, after: &Position, end: Option<Position>) -> R<(Position, Vec<Position>)> {
    let position = |r: &Row<'_>| Ok((r.get(0)?, r.get(1)?, r.get(2)?));
    let end = match end {
        Some(v) => v,
        None => c.db.query_row(
            "SELECT created,repo,number FROM merge_queue ORDER BY created DESC,repo DESC,number DESC LIMIT 1",
            [],position
        ).optional()?.unwrap_or_default()
    };
    let page = list(
        c.db,
        "SELECT created,repo,number FROM merge_queue
         WHERE (created,repo,number)>(?,?,?) AND (created,repo,number)<=(?,?,?)
         ORDER BY created,repo,number LIMIT 64",
        params![after.0, after.1, after.2, end.0, end.1, end.2],
        position,
    )?;
    Ok((end, page))
}

fn run_queued(c: &Ctx, (created, repo, number): Position) -> R<bool> {
    let entry = c.db.query_row(
        "SELECT q.method,q.head,coalesce(t.digest,'') FROM merge_queue q LEFT JOIN tokens t ON q.token=t.id
         WHERE q.repo=? AND q.number=? AND q.created=?",
        params![repo,number,created],
        |r| Ok((r.get::<_,String>(0)?, r.get::<_,String>(1)?, r.get::<_,String>(2)?))
    ).optional()?;
    let Some((method, head, digest)) = entry else {
        return Ok(false);
    };
    let check = || {
        ensure!(!digest.is_empty(), unauth());
        let actor = Ctx {
            app: c.app,
            ..auth(c.db, c.root, &digest)?
        };
        actor.authorize("merge_with")?;
        let r = actor.repo(&repo, 4)?;
        let i = issues::load(&actor, &repo, number)?;
        let (live, base) = heads(&actor, &r, &i)?;
        ensure!(i.state == "open" && live == head, stale());
        Ok::<_, anyhow::Error>((actor, r, i, base))
    };
    let (actor, r, i, base) = match check() {
        Ok(result) => result,
        Err(e) => {
            let error = status(e);
            if !matches!(
                error.code(),
                tonic::Code::Unauthenticated
                    | tonic::Code::PermissionDenied
                    | tonic::Code::NotFound
                    | tonic::Code::Aborted
                    | tonic::Code::FailedPrecondition
            ) {
                return Err(error.into());
            }
            dequeue(c, &repo, number)?;
            c.event(&repo, "merge.cancelled", "stale or unauthorized", number)?;
            return Ok(false);
        }
    };
    if !evaluate(&actor, &r, &i)?.reasons.is_empty() {
        return Ok(false);
    }
    crate::security::space(actor.root, 0)?;
    perform(
        &actor,
        MergeSpec {
            repo,
            number,
            head,
            base,
            squash: false,
        },
        &method,
    )?;
    *c.journal.borrow_mut() = actor.journal.into_inner();
    Ok(true)
}

impl App {
    pub async fn process_queue(self) {
        let mut after = Position::default();
        let mut end = None;
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            let cursor = after.clone();
            let bound = end.clone();
            let (last, page) = match self
                .execute(String::new(), true, move |c| queue_page(c, &cursor, bound))
                .await
            {
                Ok(page) => page,
                Err(e) => {
                    eprintln!("merge queue: {e}");
                    continue;
                }
            };
            if page.is_empty() {
                after = Position::default();
                end = None;
                continue;
            }
            end = Some(last.clone());
            for key in page {
                after = key.clone();
                match self.run(String::new(), move |c| run_queued(c, key)).await {
                    Ok(true) => break,
                    Ok(false) => (),
                    Err(e) => eprintln!("merge queue {}/{}: {e}", after.1, after.2),
                }
            }
            if after == last {
                after = Position::default();
                end = None;
            }
        }
    }
}
