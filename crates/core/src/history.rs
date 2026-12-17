// [INPUT]: 仓库管理员提交的来源、外部编号和分批协作记录
// [OUTPUT]: 本地工作项、评论、历史评审和可续读的持久映射
// [POS]: 使用 RPC 事务保障整批原子性，历史作者不授予本地身份
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{issues, store::*};
use prost::Message;

// 本地账号名称不允许冒号。历史分支名只用于展示，绝不解析为本地引用。
pub(crate) fn ensure_live_mr(item: &Item) -> R<()> {
    ensure!(
        item.kind != "mr" || !item.author.starts_with("external:"),
        blocked("imported merge request is historical")
    );
    Ok(())
}

fn identifier(value: &str) -> bool {
    (1..=200).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_./".contains(&b))
}

fn valid_name(value: &str) -> bool {
    !value.trim().is_empty() && value.len() <= 255 && !value.chars().any(char::is_control)
}

// 同名分类只复用，不覆盖仓库原有的描述、颜色或关闭状态。
fn metadata(c: &Ctx, repo: &str, kind: &str, name: &str, record: Option<&HistoryRecord>) -> R<()> {
    ensure!(valid_name(name), bad("invalid metadata name"));
    let description = record.map(|r| r.body.clone()).unwrap_or_default();
    let body = if kind == "label" {
        encode(&Label {
            repo: repo.into(),
            name: name.into(),
            description,
            color: record.map(|r| r.color.clone()).unwrap_or_default(),
            ..Default::default()
        })?
    } else {
        encode(&Milestone {
            repo: repo.into(),
            name: name.into(),
            description,
            closed: record.is_some_and(|r| r.state == "closed"),
            ..Default::default()
        })?
    };
    c.db.execute(
        "INSERT INTO metadata(repo,kind,name,body) VALUES(?,?,?,?) ON CONFLICT DO NOTHING",
        params![repo, kind, name, body],
    )?;
    Ok(())
}

fn parent(c: &Ctx, repo: &str, source: &str, number: i64) -> R<HistoryMapping> {
    let body = c.db.query_row(
        "SELECT body FROM history_mappings WHERE repo=? AND source=? AND original_number=? AND kind IN ('issue','mr')",
        params![repo,source,number], |row|row.get::<_,String>(0)
    ).optional()?.ok_or_else(|| blocked("import parent issue or MR first"))?;
    Ok(decode(&body)?)
}

fn insert(c: &Ctx, repo: &str, source: &str, r: HistoryRecord, m: &mut HistoryMapping) -> R<()> {
    ensure!(
        r.body.len() <= 65536
            && !r.body.contains('\0')
            && [&r.head, &r.base, &r.oid, &r.color]
                .iter()
                .all(|s| !s.chars().any(char::is_control))
            && r.color.len() <= 64
            && r.created >= 0
            && (r.updated == 0 || r.updated >= r.created)
            && r.head.len() <= 512
            && r.base.len() <= 512
            && r.oid.len() <= 128
            && r.author.len() <= 200
            && !r.author.chars().any(char::is_control)
            && (r.author_id.is_empty() || identifier(&r.author_id)),
        bad("invalid history fields")
    );
    if matches!(r.kind.as_str(), "label" | "milestone") {
        ensure!(r.number == 0, bad("metadata has no item number"));
        metadata(c, repo, &r.kind, &r.title, Some(&r))?;
        m.name = r.title;
        return Ok(());
    }
    ensure!(
        r.number > 0 && r.created > 0 && valid_name(&r.author),
        bad("missing number, time or author")
    );
    let author = format!("external:{source}:{}", r.author);
    match r.kind.as_str() {
        "issue" | "mr" => {
            let mr = r.kind == "mr";
            ensure!(
                matches!(r.state.as_str(), "open" | "closed") || (mr && r.state == "merged"),
                bad("invalid item state")
            );
            ensure!(
                mr || (r.head.is_empty() && r.base.is_empty() && r.oid.is_empty() && !r.draft),
                bad("MR fields on issue")
            );
            ensure!(
                r.labels.len() <= 64 && !r.title.contains('\0'),
                bad("invalid labels or title")
            );
            for label in &r.labels {
                metadata(c, repo, "label", label, None)?;
            }
            if !r.milestone.is_empty() {
                metadata(c, repo, "milestone", &r.milestone, None)?;
            }
            m.local_number = c.db.query_row(
                "SELECT coalesce(max(number),0)+1 FROM items WHERE repo=?",
                [&repo],
                |row| row.get(0),
            )?;
            let mut item = Item {
                repo: repo.into(),
                number: m.local_number,
                kind: r.kind,
                title: r.title,
                body: r.body,
                author,
                state: r.state,
                labels: r.labels,
                milestone: r.milestone,
                head: r.head,
                base: r.base,
                draft: r.draft,
                merged_oid: r.oid,
                created: r.created,
                updated: r.updated.max(r.created),
                ..Default::default()
            };
            issues::persist(c, &mut item)?;
        }
        "comment" | "review" => {
            let target = parent(c, repo, source, r.number)?;
            m.local_number = target.local_number;
            if r.kind == "review" {
                ensure!(
                    target.kind == "mr"
                        && matches!(
                            r.verdict.as_str(),
                            "approve" | "changes" | "comment" | "dismissed"
                        ),
                    bad("invalid review or parent")
                );
                let review = Decision {
                    repo: repo.into(),
                    number: m.local_number,
                    reviewer: author,
                    verdict: r.verdict,
                    body: r.body,
                    head: r.oid,
                    created: r.created,
                };
                m.local_id = c.db.query_row(
                    "INSERT INTO reviews(repo,number,body) VALUES(?,?,?) RETURNING rowid",
                    params![repo, m.local_number, encode(&review)?],
                    |row| row.get(0),
                )?;
            } else {
                ensure!(!r.body.trim().is_empty(), bad("empty comment"));
                m.local_id = c.db.query_row(
                    "INSERT INTO comments(repo,number) VALUES(?,?) RETURNING id",
                    params![repo, m.local_number],
                    |row| row.get(0),
                )?;
                let comment = Discussion {
                    repo: repo.into(),
                    number: m.local_number,
                    id: m.local_id,
                    author,
                    created: r.created,
                    body: r.body,
                    ..Default::default()
                };
                c.db.execute(
                    "UPDATE comments SET body=? WHERE id=?",
                    params![encode(&comment)?, m.local_id],
                )?;
            }
        }
        _ => return Err(bad("unknown history kind")),
    }
    Ok(())
}

pub fn import_history(c: &Ctx, x: HistoryBatch) -> R<HistoryResult> {
    c.unrestricted()?;
    let repo = c.repo(&x.repo, 5)?.id;
    ensure!(identifier(&x.source), bad("invalid source"));
    ensure!(
        (1..=100).contains(&x.records.len()) && x.encoded_len() <= 1024 * 1024,
        bad("history batch size")
    );
    crate::security::space(c.root, x.encoded_len() as u64)?;
    let mut seq: i64 = c.db.query_row(
        "SELECT coalesce(max(seq),0) FROM history_mappings WHERE repo=?",
        [&repo],
        |row| row.get(0),
    )?;
    let mut out = HistoryResult::default();
    for r in x.records {
        ensure!(
            identifier(&r.external_id) && identifier(&r.kind),
            bad("invalid external id or kind")
        );
        let digest = hash(r.encode_to_vec());
        let previous = c.db.query_row(
            "SELECT digest,body FROM history_mappings WHERE repo=? AND source=? AND kind=? AND external_id=?",
            params![repo, x.source, r.kind, r.external_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        ).optional()?;
        if let Some((existing, body)) = previous {
            ensure!(
                existing == digest,
                Status::already_exists(format!("changed {} {}", r.kind, r.external_id))
            );
            out.mappings.push(decode(&body)?);
            out.skipped += 1;
            continue;
        }
        seq = seq.checked_add(1).ok_or_else(full)?;
        let mut m = HistoryMapping {
            seq,
            source: x.source.clone(),
            kind: r.kind.clone(),
            external_id: r.external_id.clone(),
            original_number: r.number,
            author: r.author.clone(),
            author_id: r.author_id.clone(),
            created: r.created,
            ..Default::default()
        };
        insert(c, &repo, &x.source, r, &mut m)?;
        c.db.execute(
            "INSERT INTO history_mappings(repo,seq,source,kind,external_id,original_number,digest,body) VALUES(?,?,?,?,?,?,?,?)",
            params![repo,seq,x.source,m.kind,m.external_id,m.original_number,digest,encode(&m)?],
        )?;
        out.mappings.push(m);
        out.imported += 1;
    }
    if out.imported > 0 {
        c.access_log("history.imported", &repo)?;
    }
    Ok(out)
}

pub fn list_history_mappings(c: &Ctx, x: HistoryQuery) -> R<HistoryMappings> {
    c.unrestricted()?;
    let r = c.repo(&x.repo, 1)?;
    ensure!(r.role == 5, denied());
    ensure!(
        x.after >= 0 && (x.source.is_empty() || identifier(&x.source)),
        bad("invalid source or cursor")
    );
    Ok(HistoryMappings {
        mappings: jsons(
            c.db,
            "SELECT body FROM history_mappings WHERE repo=?1 AND (?2='' OR source=?2) AND seq>?3 ORDER BY seq LIMIT ?4",
            params![r.id, x.source, x.after, limit(x.limit)],
        )?,
    })
}
