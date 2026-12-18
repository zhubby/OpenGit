<!--
[INPUT]: 目标仓库、合并请求编号、入队凭据和当前分支规则。
[OUTPUT]: 排队、分页查看、失败诊断、提前重试和取消流程。
[POS]: 1.7 开发版的 og 与 gRPC 合并队列指南。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 合并队列

需要等审批或 CI 时可先排队。用目标仓库查询，跨 Fork 请求也使用上游仓库和上游编号。

```sh
og mr merge 2 -R alice/demo --method rebase --enqueue
og mr queue -R alice/demo --limit 50 --json
```

查询要求仓库读取权限。限制操作范围的令牌还需 `issues:read`。列表按入队时间和编号排序，默认 50 项，最多 200 项。把响应中非空的 `next` 原样传给下一次的 `--after`。翻页期间队列会变化，重新从第一页可核对最新状态。

| 状态 | 含义 | 处理方式 |
| --- | --- | --- |
| `queued` | 等待检查或尚未满足准入条件 | 查看审批、分支冲突、检查结果和保护规则 |
| `backoff` | 执行失败，等待下一次重试 | 查看 `reason`、连续失败次数 `failures` 与 Unix 秒 `retry_at` |
| `retry_due` | 等待期已结束 | 后台会在后续轮询时复核 |

`linear_merge_impossible` 表示无法按所选策略线性合并，`precondition` 表示其他前置条件未满足。遇到 `capacity` 或 `unavailable` 时请管理员检查资源和可用性。其余错误归为 `merge_failed`。列表不会返回底层错误正文或入队凭据。

## 重试与取消

修复原因后，具有维护权限（角色 4 或更高）的成员可提前结束退避。限定操作范围时还需 `reviews:write`。

```sh
og mr retry 2 -R alice/demo
og mr queue -R alice/demo
```

只接受处于 `backoff` 的请求。操作记录为 `merge.retry_requested`。重试保留原入队凭据与失败次数，后台仍会复核授权、源提交、审批、检查和分支规则。成功回执仅说明已解除等待。需要换合并策略时用 `og mr cancel 2 -R alice/demo` 取消后重新排队。

每隔约 2 秒取一批，跨仓按游标最多检查 64 项，每批最多成功合并一项。每轮固定扫描终点，结束后从头检查。等待正常审批或检查不会增加失败次数。执行连续失败时依次等待 8、16、32、64、128、256 秒，之后每次等待 300 秒。排队记录和退避状态保存在数据库中，重启后继续等待原退避时间。成功合并、取消和重新排队会清理退避记录。
