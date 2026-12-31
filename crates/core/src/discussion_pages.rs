// [INPUT]: 当前仓库权限、工作项编号、已返回评论 ID 和每页数量
// [OUTPUT]: 按页补齐附件的有序评论、数量与编码预算、后续游标和完整性标记
// [POS]: 与旧 ListComments 并存，每一页重新授权，不预读全部讨论正文
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{issues, merge, store::*};
use prost::Message;

const PAGE_BYTES: usize = 3 * 1024 * 1024;

pub(crate) fn list_comment_page(c: &Ctx, x: DiscussionQuery) -> R<DiscussionPage> {
    ensure!(
        x.number > 0 && x.after >= 0 && (0..=200).contains(&x.limit) && (!x.latest || x.after == 0),
        bad("comment page")
    );
    let r = c.repo(&x.repo, 1)?;
    let item = issues::item_record(c, &r.id, x.number)?;
    let head = if item.kind == "mr" {
        merge::heads(c, &r, &item).map(|v| v.0).unwrap_or_default()
    } else {
        String::new()
    };
    let count = if x.limit == 0 { 50 } else { x.limit };
    let mut out = DiscussionPage {
        next: x.after,
        ..Default::default()
    };
    // 先用原始正文大小限制批次，最多读取 201 行。首个超预算记录独立读取并显式拒绝。
    let size =
        c.db.dialect("length(CAST(body AS BLOB))", "octet_length(body)");
    let order = if x.latest { "DESC" } else { "ASC" };
    let sql = format!(
        "WITH candidates AS (
        SELECT id,body,{size} AS size FROM comments
        WHERE repo=?1 AND number=?2 AND id>?3 ORDER BY id {order} LIMIT ?4
    ), bounded AS (SELECT id,body,size,sum(size) OVER (ORDER BY id {order}) AS bytes FROM candidates)
    SELECT id,body FROM bounded WHERE bytes-size<?5 ORDER BY id {order}"
    );
    let rows = list(
        c.db,
        &sql,
        params![r.id, x.number, x.after, count + 1, PAGE_BYTES as i64],
        |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
    )?;
    let mut comments = Vec::with_capacity(rows.len());
    for (id, body) in rows.into_iter().take(count as usize) {
        let mut comment: Discussion = decode(&body)?;
        ensure!(
            comment.id == id && comment.repo == r.id && comment.number == x.number,
            Status::data_loss("invalid stored comment")
        );
        if item.kind == "mr" {
            comment.outdated = !comment.oid.is_empty() && comment.oid != head;
        }
        comments.push(comment);
    }
    crate::issue_attachments::attach_comments(c, &r, x.number, &mut comments)?;
    let mut encoded = 0;
    for comment in comments {
        let bytes = comment.encoded_len();
        let size = 1 + prost::length_delimiter_len(bytes) + bytes;
        let next_len = DiscussionPage {
            next: out.next,
            ..Default::default()
        }
        .encoded_len();
        // 留出 next 与 more 的最大编码开销，保证最终响应在固定预算内。
        if encoded + next_len + size + 13 > PAGE_BYTES {
            ensure!(!out.comments.is_empty(), full());
            break;
        }
        encoded += size;
        out.next = comment.id;
        out.comments.push(comment);
    }
    if x.latest {
        out.comments.reverse();
        out.next = out.comments.last().map(|c| c.id).unwrap_or(0);
        ensure!(out.encoded_len() <= PAGE_BYTES, full());
        return Ok(out);
    }
    out.more = c.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM comments WHERE repo=? AND number=? AND id>?)",
        params![r.id, x.number, out.next],
        |row| row.get(0),
    )?;
    ensure!(out.encoded_len() <= PAGE_BYTES, full());
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn setup(root: &Path) -> (App, Connection) {
        let app = App::open(root).unwrap();
        let db = Connection::local(root).unwrap();
        for login in ["alice", "reader", "outsider"] {
            db.execute(
                "INSERT INTO principals(name,kind) VALUES(?,'user')",
                [&login],
            )
            .unwrap();
        }
        (app, db)
    }
    fn actor<'a>(db: &'a Connection, root: &'a Path, user: &str) -> Ctx<'a> {
        Ctx {
            user: user.into(),
            cap: 5,
            ..auth(db, root, "").unwrap()
        }
    }
    fn seed(c: &Ctx, count: i64, body: &str) -> (Repository, Item) {
        let repo = crate::repos::create_repository(
            c,
            NewRepo {
                name: "discussion".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let item = issues::create_issue(
            c,
            NewItem {
                repo: repo.id.clone(),
                title: "Discussion".into(),
                ..Default::default()
            },
        )
        .unwrap();
        for _ in 0..count {
            issues::comment(
                c,
                Discussion {
                    repo: repo.id.clone(),
                    number: item.number,
                    body: body.into(),
                    ..Default::default()
                },
            )
            .unwrap();
        }
        (repo, item)
    }
    #[test]
    fn paginates_exact_ids_and_rechecks_current_repository_access() {
        let temporary = tempfile::tempdir().unwrap();
        let root = temporary.path();
        let (_app, db) = setup(root);
        let owner = actor(&db, root, "alice");
        let (repo, item) = seed(&owner, 201, "comment");
        crate::repos::set_collaborator(
            &owner,
            Grant {
                repo: repo.id.clone(),
                login: "reader".into(),
                role: 1,
                ..Default::default()
            },
        )
        .unwrap();
        let reader = actor(&db, root, "reader");
        let query = |after, limit| DiscussionQuery {
            repo: repo.id.clone(),
            number: item.number,
            after,
            limit,
            latest: false,
        };
        let first = list_comment_page(&reader, query(0, 0)).unwrap();
        assert_eq!(first.comments.len(), 50);
        assert!(first.more);
        assert_eq!(first.next, first.comments.last().unwrap().id);
        let tail = list_comment_page(
            &reader,
            DiscussionQuery {
                latest: true,
                ..query(0, 50)
            },
        )
        .unwrap();
        assert_eq!(tail.comments.len(), 50);
        assert_eq!(tail.comments.first().unwrap().id, 152);
        assert_eq!(tail.next, 201);
        assert!(!tail.more);
        let rest = list_comment_page(&reader, query(first.next, 200)).unwrap();
        assert_eq!(rest.comments.len(), 151);
        assert!(!rest.more);
        assert_eq!(rest.comments.first().unwrap().id, first.next + 1);
        let all = issues::list_comments(
            &reader,
            ItemKey {
                repo: repo.id.clone(),
                number: item.number,
            },
        )
        .unwrap();
        assert_eq!(all.comments.len(), 201);
        assert_eq!(
            status(list_comment_page(&actor(&db, root, "outsider"), query(0, 50)).unwrap_err())
                .code(),
            tonic::Code::NotFound
        );
        crate::repos::set_collaborator(
            &owner,
            Grant {
                repo: repo.id.clone(),
                login: "reader".into(),
                role: 0,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(
            status(list_comment_page(&reader, query(first.next, 50)).unwrap_err()).code(),
            tonic::Code::NotFound
        );
        for bad_query in [
            query(-1, 50),
            query(0, -1),
            query(0, 201),
            DiscussionQuery {
                latest: true,
                ..query(1, 50)
            },
        ] {
            assert_eq!(
                status(list_comment_page(&owner, bad_query).unwrap_err()).code(),
                tonic::Code::InvalidArgument
            );
        }
        let mut scoped = actor(&db, root, "alice");
        scoped.permissions = vec!["issues:read".into()];
        assert!(scoped.authorize("list_comment_page").is_ok());
        scoped.permissions = vec!["code:read".into()];
        assert!(scoped.authorize("list_comment_page").is_err());
    }
    #[test]
    fn oversized_single_row_fails_explicitly_without_advancing_cursor() {
        let temporary = tempfile::tempdir().unwrap();
        let root = temporary.path();
        let (_app, db) = setup(root);
        let owner = actor(&db, root, "alice");
        let (repo, item) = seed(&owner, 1, "small");
        let query = DiscussionQuery {
            repo: repo.id.clone(),
            number: item.number,
            after: 0,
            limit: 50,
            latest: false,
        };
        let first = list_comment_page(&owner, query.clone()).unwrap();
        let mut large = first.comments[0].clone();
        large.path = "x".repeat(PAGE_BYTES);
        db.execute(
            "UPDATE comments SET body=? WHERE id=?",
            params![encode(&large).unwrap(), large.id],
        )
        .unwrap();
        assert_eq!(
            status(list_comment_page(&owner, query).unwrap_err()).code(),
            tonic::Code::ResourceExhausted
        );
    }
    #[test]
    fn bounds_encoded_bytes_without_gaps_and_preserves_int64_ids() {
        let temporary = tempfile::tempdir().unwrap();
        let root = temporary.path();
        let (_app, db) = setup(root);
        let owner = actor(&db, root, "alice");
        let (repo, item) = seed(&owner, 70, &"x".repeat(60_000));
        let query = |after| DiscussionQuery {
            repo: repo.id.clone(),
            number: item.number,
            after,
            limit: 200,
            latest: false,
        };
        let first = list_comment_page(&owner, query(0)).unwrap();
        assert!(first.comments.len() < 70 && first.comments.len() > 1);
        assert!(first.more);
        assert!(first.encoded_len() <= PAGE_BYTES);
        let next = list_comment_page(&owner, query(first.next)).unwrap();
        assert!(!next.more);
        assert_eq!(first.comments.len() + next.comments.len(), 70);
        assert!(next.comments.iter().all(|c| c.id > first.next));
        let tail = list_comment_page(
            &owner,
            DiscussionQuery {
                latest: true,
                ..query(0)
            },
        )
        .unwrap();
        assert!(tail.comments.len() < 70 && tail.comments.len() > 1);
        assert!(tail.encoded_len() <= PAGE_BYTES);
        assert_eq!(tail.next, 70);
        assert!(!tail.more);
        assert!(tail.comments.windows(2).all(|pair| pair[0].id < pair[1].id));
        let id = i64::MAX - 1;
        let large = Discussion {
            id,
            repo: repo.id.clone(),
            number: item.number,
            body: "Large id".into(),
            ..Default::default()
        };
        db.execute(
            "INSERT INTO comments(id,repo,number,body) VALUES(?,?,?,?)",
            params![id, repo.id, item.number, encode(&large).unwrap()],
        )
        .unwrap();
        let last = list_comment_page(&owner, query(id - 1)).unwrap();
        assert_eq!(last.next, id);
        assert_eq!(last.comments[0].id, id);
        assert!(!last.more);
    }
}
