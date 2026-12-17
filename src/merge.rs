// [INPUT]: 工作项、提交快照、评审、分支规则及检查记录
// [OUTPUT]: MR 准入、合并、补记与检查上报
// [POS]: 合并前验证两端引用，失败保留源分支
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{git, issues, store::*};
pub fn role(c: &Ctx, r: &Repository, user: &str) -> R<i64> {
    if !c.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM principals WHERE kind='user' AND NOT disabled AND name=?)",
        [user],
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
    ensure!(
        i.kind == "mr" && i.head != i.base,
        bad("distinct MR branches required")
    );
    let dir = git::path(c, r);
    Ok((
        git::exact(&dir, &branch(&i.head))?,
        git::exact(&dir, &branch(&i.base))?,
    ))
}
pub fn create_merge_request(c: &Ctx, x: NewItem) -> R<Item> {
    let r = c.repo(&x.repo, 3)?;
    let item = issues::create(c, x, true)?;
    let (head, base) = heads(c, &r, &item)?;
    let dir = git::path(c, &r);
    ensure!(
        git::run(&dir, &["rev-list", "--count", &format!("{base}..{head}")])? != "0",
        blocked("no changes")
    );
    git::run(
        &dir,
        &[
            "update-ref",
            &format!("refs/odyssey/mr/{}/{}", item.number, head),
            &head,
        ],
    )?;
    Ok(item)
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
    git::run(
        &git::path(c, &r),
        &[
            "update-ref",
            &format!("refs/odyssey/mr/{}/{}", i.number, head),
            &head,
        ],
    )?;
    x.reviewer = c.user.clone();
    x.repo = r.id;
    x.created = now();
    c.db.execute(
        "INSERT INTO reviews VALUES(?,?,?)",
        params![x.repo, x.number, encode(&x)?],
    )?;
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
        "INSERT OR REPLACE INTO checks VALUES(?,?,?,?,?)",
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
    if git::run(&dir, &["rev-list", "--count", &format!("{base}..{head}")])? == "0" {
        out.reasons.push("no changes".into());
    }
    if git::run(&dir, &["merge-tree", "--write-tree", &base, &head]).is_err() {
        out.reasons.push("conflict".into());
    }
    let key = ItemKey {
        repo: r.id.clone(),
        number: i.number,
    };
    let mut seen = std::collections::HashSet::new();
    for v in list_reviews(c, key.clone())?.reviews.into_iter().rev() {
        if v.head != head
            || v.verdict == "comment"
            || !seen.insert(v.reviewer.clone())
            || role(c, r, &v.reviewer)? < 3
        {
            continue;
        }
        if v.verdict == "approve" {
            out.approvals += 1;
        } else {
            out.reasons.push("changes requested".into());
        }
    }
    if i.base == r.branch {
        let rules = r.rules.as_ref().unwrap();
        if out.approvals < rules.approvals {
            out.reasons.push("approval required".into());
        }
        if rules.resolve_threads
            && issues::list_comments(c, key)?
                .comments
                .iter()
                .any(|v| !v.path.is_empty() && !v.resolved && !v.outdated)
        {
            out.reasons.push("unresolved threads".into());
        }
        for required in &rules.checks {
            let (issuer, check) = required
                .split_once('/')
                .ok_or_else(|| blocked("invalid check"))?;
            let login: Option<String> =
                c.db.query_row(
                    "SELECT t.login FROM checks k JOIN tokens t ON k.issuer=t.id AND k.repo=t.repo
                 WHERE k.repo=? AND k.oid=? AND k.issuer=? AND k.name=? AND t.service
                 AND t.expires>? AND json_extract(k.body,'$.status')='success'",
                    params![r.id, head, issuer, name(check)?, now()],
                    |row| row.get(0),
                )
                .optional()?;
            // 令牌可能还在有效期内，但签发人已失去仓库访问权。
            if login
                .as_deref()
                .map(|user| role(c, r, user))
                .transpose()?
                .unwrap_or(0)
                == 0
            {
                out.reasons.push(format!("check {required}"));
            }
        }
    }
    Ok(out)
}
pub fn merge_status(c: &Ctx, x: ItemKey) -> R<Eligibility> {
    let r = c.repo(&x.repo, 1)?;
    evaluate(c, &r, &issues::load(c, &r.id, x.number)?)
}
pub fn merge(c: &Ctx, x: MergeSpec) -> R<Item> {
    let r = c.repo(&x.repo, 4)?;
    let i = issues::load(c, &r.id, x.number)?;
    let result = evaluate(c, &r, &i)?;
    ensure!(result.head == x.head && result.base == x.base, stale());
    ensure!(
        result.reasons.is_empty(),
        blocked(&result.reasons.join(", "))
    );
    let dir = git::path(c, &r);
    let tree = git::run(&dir, &["merge-tree", "--write-tree", &x.base, &x.head])?;
    let mut args = vec!["commit-tree", &tree, "-p", &x.base, "-m", &i.title];
    if !x.squash {
        args.extend(["-p", &x.head]);
    }
    let commit = git::run(&dir, &args)?;
    git::update(
        c,
        &r,
        git::Change {
            key: branch(&i.base),
            old: x.base,
            new: commit,
        },
        i.number,
        Some((&branch(&i.head), &x.head)),
    )?;
    issues::load(c, &r.id, x.number)
}
pub fn complete(c: &Ctx, r: &Repository, n: i64, oid: &str) -> R<()> {
    let mut i = issues::load(c, &r.id, n)?;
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
