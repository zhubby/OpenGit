// [INPUT]: 当前调用身份、原 RPC 方法、幂等键与已保存的请求摘要和响应。
// [OUTPUT]: 查询和重放共用的类型化操作回执、方法授权与仓库权限复核。
// [POS]: 不再执行原写入。回执仅在当前身份仍能访问原资源时可读。
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::*;
use prost::Message;

pub fn get_operation_receipt(c: &Ctx, x: OperationReceiptQuery) -> R<OperationReceipt> {
    ensure!(!c.token.is_empty(), unauth());
    ensure!(
        (1..=128).contains(&x.method.len()) && (1..=128).contains(&x.key.len()),
        bad("operation receipt key")
    );
    find(c, &c.receipt_actor()?, &x.method, &x.key)?.ok_or_else(absent)
}

pub(crate) fn find(c: &Ctx, actor: &str, method: &str, key: &str) -> R<Option<OperationReceipt>> {
    let min_role = match method {
        "create_repository" => 5,
        "update_repository" => 4,
        "transfer_repository" | "delete_repository" | "restore_repository" | "purge_repository" => {
            5
        }
        "set_collaborator" | "set_path_rule" | "set_rules" | "set_ref_rule" | "create_webhook"
        | "update_webhook" | "delete_webhook" => 5,
        "create_release" | "update_release" | "delete_release" | "delete_asset" => 4,
        "merge" | "merge_with" | "retry_merge" | "cancel_merge" => 3,
        "merge_preview" => 3,
        "create_merge_request"
        | "review"
        | "commit_file"
        | "commit_files"
        | "apply_commit"
        | "change_ref" => 3,
        "restore_ref" => 4,
        "sync_fork" | "refresh_cross_merge" | "cross_merge" => 3,
        "report_check" => 1,
        "fork_repository" => 1,
        "create_issue" | "update_item" | "comment" | "delete_comment" => 1,
        "resolve_discussion" => 1,
        "unapprove" => 3,
        "set_assignees" | "put_label" | "put_milestone" | "set_relation" => 2,
        _ => return Err(bad("unsupported idempotency key")),
    };
    let saved =
        c.db.query_row(
            "SELECT digest,repo,result FROM requests WHERE actor=? AND method=? AND key=?",
            params![actor, method, key],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Vec<u8>>(2)?,
                ))
            },
        )
        .optional()?;
    let Some((fingerprint, repo, result)) = saved else {
        return Ok(None);
    };
    c.authorize(method)?;
    // 归档和软删除可能正是原操作的结果。仍需验证仓库存在和当前角色。
    let cross = matches!(method, "cross_merge" | "refresh_cross_merge" | "sync_fork");
    let role = if method == "delete_repository" {
        let mut target = c.lookup(&repo)?;
        c.access(&mut target)?;
        ensure!(target.role == 5, absent());
        target.role
    } else if matches!(method, "update_repository" | "restore_repository") {
        let role = c.repo(&repo, 1)?.role;
        ensure!(role >= min_role, denied());
        role
    } else {
        c.repo(&repo, if cross { 1 } else { min_role })?.role
    };
    // 单仓恢复仅保留占位键，不能把空响应解码成成功的 Empty 回执。
    ensure!(fingerprint != "restored", stale());
    // 旧记录的 repo 取决于原操作最后读取哪一仓。以保存的响应重新核对源仓和上游。
    if method == "sync_fork" {
        let fork = Repository::decode(result.as_slice())?;
        c.repo(&fork.id, min_role)?;
    } else if cross {
        let item = Item::decode(result.as_slice())?;
        let (source, _) = item.head.split_once(':').ok_or_else(stale)?;
        c.repo(&item.repo, 1)?;
        c.repo(source, min_role)?;
    } else if method == "resolve_discussion" && role < 3 {
        ensure!(
            Discussion::decode(result.as_slice())?.author == c.user,
            denied()
        );
    } else if method == "update_item" && role < 2 {
        ensure!(Item::decode(result.as_slice())?.author == c.user, denied());
    }
    Ok(Some(OperationReceipt {
        method: method.into(),
        key: key.into(),
        state: "committed".into(),
        repo,
        fingerprint,
        result,
        result_type: crate::rpc::result_type(method).into(),
    }))
}
