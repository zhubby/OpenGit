// [INPUT]: 已授权的目标仓、无需工作项附件的 MR、版本上界和可选的版本内游标
// [OUTPUT]: 独立评审分页、按源提交归组的评审与行内讨论，允许新客户端续读超大版本
// [POS]: 在同一只读事务中按行号分批取正文，保留旧客户端的整版语义
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{issues, merge, store::*};
use prost::Message;
use std::collections::HashMap;

const PAGE_BYTES: usize = 3 * 1024 * 1024;
const INVALID: &str = "invalid review cursor";

#[derive(Clone, Copy, Default)]
struct Position {
    review: i64,
    comment: i64,
}

impl Position {
    fn cursor(self, repo: &str, number: i64, version: i64) -> String {
        format!("{repo}.{number}.{version}.{}.{}", self.review, self.comment)
    }

    fn parse(repo: &str, query: &ReviewHistoryQuery) -> R<(i64, Self)> {
        let cursor = query.cursor.as_deref().unwrap_or_default();
        if cursor.is_empty() {
            ensure!(query.before >= 0, bad(INVALID));
            return Ok((0, Self::default()));
        }
        ensure!(query.before == 0 && cursor.len() <= 128, bad(INVALID));
        let mut parts = cursor.rsplit('.');
        let mut value = || {
            parts
                .next()
                .and_then(|s| s.parse::<i64>().ok())
                .ok_or_else(|| bad(INVALID))
        };
        let comment = value()?;
        let review = value()?;
        let version = value()?;
        let pos = Self { review, comment };
        ensure!(
            version > 0
                && review >= 0
                && comment >= 0
                && (review > 0 || comment > 0)
                && cursor == pos.cursor(repo, query.number, version),
            bad(INVALID)
        );
        Ok((version, pos))
    }
}

struct History<'a> {
    db: &'a Connection,
    repo: &'a str,
    number: i64,
    current: &'a str,
}

impl History<'_> {
    // PostgreSQL 提取其他字段时也会解析正文中的 JSON 转义，不能表示 NUL。
    // 仅在定位用的副本上替换，返回值始终取自原始正文。
    fn metadata(&self) -> &'static str {
        self.db.dialect(
            "c.body",
            "replace(c.body,chr(92)||'u0000',chr(92)||'uFFFD')::json",
        )
    }

    // 每批最多 64 个候选。累计原始字节数达到 512 KiB 即停止继续取正文，
    // 第一行超限也能独占一批。窗口只保留编号和长度，避免暂存整批超长路径。
    fn batch(&self, after: i64, head: &str, comments: bool) -> R<Vec<(i64, String)>> {
        let body = self.metadata();
        let (table, key, candidates) = if comments {
            // 只为本批候选评论回溯父链。父评论必须来自同一工作项且编号更小。
            // 包含独立行内位置的回复按自身的 oid 归组，普通讨论不进入评审历史。
            ("comments", "id", format!(
                "batch AS (
                     SELECT id FROM comments WHERE repo=?1 AND number=?2 AND id>?3
                     ORDER BY id LIMIT 64
                 ), ancestors(origin,id,inline_comment,oid,parent) AS (
                     SELECT b.id,c.id,{body}->>'path'<>'',{body}->>'oid',CAST({body}->>'reply_to' AS BIGINT)
                     FROM batch b JOIN comments c ON c.id=b.id
                     UNION ALL
                     SELECT a.origin,c.id,{body}->>'path'<>'',{body}->>'oid',CAST({body}->>'reply_to' AS BIGINT)
                     FROM ancestors a JOIN comments c ON c.id=a.parent
                     WHERE NOT a.inline_comment AND a.parent<a.id AND c.repo=?1 AND c.number=?2
                 ), candidates(id,bytes) AS (
                     SELECT b.id,CASE WHEN a.oid=?4 THEN octet_length(c.body) ELSE 0 END
                     FROM batch b JOIN comments c ON c.id=b.id
                     LEFT JOIN ancestors a ON a.origin=b.id AND a.inline_comment
                 )"
            ))
        } else {
            (
                "reviews",
                "rowid",
                format!(
                    "candidates(id,bytes) AS (
                    SELECT c.rowid,octet_length(c.body) FROM reviews c
                    WHERE c.repo=?1 AND c.number=?2 AND c.rowid>?3 AND {body}->>'head'=?4
                    ORDER BY c.rowid LIMIT 64
                 )"
                ),
            )
        };
        let sql = format!(
            "WITH RECURSIVE {candidates}, sizes AS (
                 SELECT id,bytes,sum(bytes) OVER (ORDER BY id) AS total FROM candidates
             )
             SELECT s.id,CASE WHEN s.bytes>0 THEN t.body ELSE '' END
             FROM sizes s JOIN {table} t ON t.{key}=s.id
             WHERE s.total-s.bytes<524288 ORDER BY s.id"
        );
        list(
            self.db,
            &sql,
            params![self.repo, self.number, after, head],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
    }

    fn read(
        &self,
        head: &str,
        mut pos: Position,
        budget: usize,
        split: bool,
    ) -> R<(ReviewVersion, Option<Position>)> {
        let mut group = ReviewVersion::default();
        let mut left = budget;
        let mut fits = |bytes: usize| {
            // 按原协议计算重复字段的标签和长度前缀。超大单条单独返回，末尾复核传输上限。
            let size = 1 + prost::length_delimiter_len(bytes) + bytes;
            let allowed = size <= left || (split && left == budget);
            left = left.saturating_sub(size);
            allowed
        };
        if pos.comment == 0 {
            loop {
                let rows = self.batch(pos.review, head, false)?;
                if rows.is_empty() {
                    break;
                }
                for (id, body) in rows {
                    let review: Decision = decode(&body)?;
                    if !fits(review.encoded_len()) {
                        return Ok((group, Some(pos)));
                    }
                    group.reviews.push(review);
                    pos.review = id;
                }
            }
        }
        let mut after = pos.comment;
        loop {
            let rows = self.batch(after, head, true)?;
            if rows.is_empty() {
                return Ok((group, None));
            }
            for (id, body) in rows {
                after = id;
                if body.is_empty() {
                    continue;
                }
                let mut comment: Discussion = decode(&body)?;
                comment.outdated = !comment.oid.is_empty() && comment.oid != self.current;
                if !fits(comment.encoded_len()) {
                    return Ok((group, Some(pos)));
                }
                group.comments.push(comment);
                pos.comment = id;
            }
        }
    }
}

pub(crate) fn list_review_history(c: &Ctx, x: ReviewHistoryQuery) -> R<ReviewHistory> {
    let repo = c.repo(&x.repo, 1)?;
    let item = issues::item_record(c, &repo.id, x.number)?;
    ensure!(item.kind == "mr", bad("MR required"));
    let (resume, pos) = Position::parse(&repo.id, &x)?;
    let count = if resume != 0 { 1 } else { limit(x.limit) };
    let snapshots = list(
        c.db,
        "SELECT version,head,base,ancestor FROM mr_versions
         WHERE repo=?1 AND number=?2 AND (?3=0 OR version<?3) AND (?4=0 OR version<=?4)
         ORDER BY version DESC LIMIT ?5",
        params![repo.id, x.number, x.before, resume, count + 1],
        merge::merge_version,
    )?;
    ensure!(
        resume == 0 || snapshots.first().is_some_and(|s| s.version == resume),
        bad(INVALID)
    );
    let mut page = ReviewHistory::default();
    if snapshots.is_empty() {
        return Ok(page);
    }
    let current = merge::heads(c, &repo, &item)
        .map(|v| v.0)
        .unwrap_or_default();
    let history = History {
        db: c.db,
        repo: &repo.id,
        number: x.number,
        current: &current,
    };
    let mut left = PAGE_BYTES;
    let mut previous = 0;
    let mut groups: HashMap<String, (usize, usize)> = HashMap::new();
    for snapshot in snapshots {
        if page.versions.len() == count as usize || left < snapshot.encoded_len() {
            page.next = previous;
            break;
        }
        let budget = left - snapshot.encoded_len();
        let split = page.versions.is_empty() && x.cursor.is_some();
        // 只有目标分支前进时，复用本页已有的评审与行内讨论。
        let mut group = if let Some(&(index, bytes)) = groups.get(&snapshot.head) {
            let cached = &page.versions[index];
            if bytes > budget {
                page.next = previous;
                break;
            }
            cached.clone()
        } else {
            let (group, more) = history.read(&snapshot.head, pos, budget, split)?;
            if let Some(next) = more {
                if previous != 0 {
                    page.next = previous;
                    break;
                }
                ensure!(
                    split,
                    Status::resource_exhausted("review version exceeds 3 MiB")
                );
                page.next_cursor = Some(next.cursor(&repo.id, x.number, snapshot.version));
            }
            groups.insert(
                snapshot.head.clone(),
                (page.versions.len(), group.encoded_len()),
            );
            group
        };
        previous = snapshot.version;
        // 与 1.6.0 相同，页预算仅计快照和评审集合的编码长度。
        left = budget.saturating_sub(groups[&snapshot.head].1);
        group.snapshot = Some(snapshot);
        page.versions.push(group);
        if page.next_cursor.is_some() {
            break;
        }
    }
    ensure!(
        page.encoded_len() <= 4 * 1024 * 1024,
        Status::resource_exhausted("review record exceeds gRPC limit")
    );
    Ok(page)
}

// 历史 MR 可能没有任何版本，按原始评审编号分页，避免漏掉不存在本地快照的决定。
pub(crate) fn list_review_page(c: &Ctx, x: ReviewPageQuery) -> R<ReviewPage> {
    ensure!(
        x.number > 0 && x.after >= 0 && (0..=200).contains(&x.limit),
        bad("review page")
    );
    let r = c.repo(&x.repo, 1)?;
    ensure!(
        issues::item_record(c, &r.id, x.number)?.kind == "mr",
        bad("MR required")
    );
    let count = limit(x.limit);
    let mut out = ReviewPage {
        next: x.after,
        ..Default::default()
    };
    let rows = list(
        c.db,
        "WITH candidates(id,bytes) AS (
            SELECT rowid,octet_length(body) FROM reviews
            WHERE repo=?1 AND number=?2 AND rowid>?3 ORDER BY rowid LIMIT ?4
        ), bounded AS (SELECT id,bytes,sum(bytes) OVER (ORDER BY id) AS total FROM candidates)
        SELECT b.id,r.body FROM bounded b JOIN reviews r ON r.rowid=b.id
        WHERE b.total-b.bytes<?5 ORDER BY b.id",
        params![r.id, x.number, x.after, count, PAGE_BYTES as i64],
        |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
    )?;
    let mut remaining = PAGE_BYTES - 13;
    for (id, body) in rows {
        let review: Decision = decode(&body)?;
        ensure!(
            review.repo == r.id && review.number == x.number,
            Status::data_loss("invalid stored review")
        );
        let len = review.encoded_len();
        let Some(left) = remaining.checked_sub(1 + prost::length_delimiter_len(len) + len) else {
            ensure!(!out.reviews.is_empty(), full());
            break;
        };
        remaining = left;
        out.next = id;
        out.reviews.push(review);
    }
    out.more = c.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM reviews WHERE repo=? AND number=? AND rowid>?)",
        params![r.id, x.number, out.next],
        |row| row.get(0),
    )?;
    Ok(out)
}
