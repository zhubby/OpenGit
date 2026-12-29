<!--
[INPUT]: 目标仓库、MR 编号、版本或评论续读游标和每页数量。
[OUTPUT]: 回看源与目标提交、评审决定与撤回、行内讨论及 Web 有界评论分页的操作步骤。
[POS]: 与合并准入和代码差异命令配合使用，沿用目标仓库的工作项读取权限。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 按版本查看 MR 评审历史

在目标仓库运行 `og mr history 12`，从最新版本开始查看第 12 号 MR 的评审和行内讨论。跨仓 MR 使用接收合并的仓库。调用者需要目标仓库的读取权限，限定操作范围的令牌还需要 `issues:read`。每一页都会重新检查权限。

```sh
og mr history 12 -R acme/demo --limit 2
og mr history 12 -R acme/demo --before 4 --limit 2 --json
og mr diff 12 -R acme/demo --version 3
og mr status 12 -R acme/demo
```

如果第一页列出版本 5 和 4，且仍有更早版本，终端会提示下一次加 `--before 4`。第二条命令返回版本 3 和 2。第三条命令查看版本 3 相对共同祖先的代码差异。最后一条命令按当前策略重新判断能否合并。

## 如何解读版本

- 每个版本保存源提交、目标提交和共同祖先。评审决定绑定源提交。若只有目标分支前进，同一源提交的多个版本会显示相同的评审和讨论，包括后来补充的内容。请勿跨版本累计批准票数。
- 同一源提交上，每位评审者只保留最新一次批准或要求修改作为合并依据，普通评论不会覆盖决定。评审者可通过 `Unapprove` 撤回自己的当前批准。建议携带源提交 `head`，源提交已变化时请求会返回 `ABORTED`。
- 撤回后，`og mr history` 和 `og mr reviews` 在原决定旁标注“已撤回”，JSON 返回 `withdrawn: true`。旧版评审缺少该字段时按 `false` 读取。重复撤回不会改动更早的记录，之前的决定也不会重新生效。重新提交批准后才恢复计票。
- 行内评论按文件路径、行号和源提交定位。只有父评论编号的回复会跟随所属行内讨论。评论显示当前编辑内容和解决状态。`outdated` 沿用 `ListComments` 的判断，表示评论所带的提交与当前源提交不一致。无提交编号的回复需查看父评论的状态。
- 普通评论用 `og mr view 12 --comments` 查看。用 `og mr reviews 12` 查看全部评审决定，包括没有对应本地快照的[历史导入](history.md)记录。没有本地快照的 MR 返回空版本列表。
- 删除评论使用 `DeleteComment`，传入仓库和评论 ID。作者可以删除自己的评论，维护者或 owner 可以删除仓库内任意评论。含回复的父评论必须先处理回复，避免留下无法关联的讨论。

## gRPC 和 JSON 分页

[协议](../proto/opengit.proto)中的 `ReviewHistoryQuery` 接收 `repo`、`number`、`before`、`limit` 和可选的 `cursor`。首次查询省略 `before` 或传 0。每页默认 50 个版本，`og` 支持用 `-L` 或 `--limit` 指定 1 到 200。

`--json` 保留完整的 `ReviewHistory` 对象。按版本降序遍历 `versions`，每项包含 `snapshot`、按写入顺序排列的 `reviews` 和按评论编号升序排列的 `comments`。服务端按约 3 MiB 的预算提前分页，优先返回完整版本。

从 1.6.1 开始，`og mr history` 自动启用版本内分段。直接调用 `ListReviewHistory` 时，首次查询和每次用 `before` 翻页都要显式传 `cursor=""` 才能启用。按以下顺序判断下一页。

1. 有 `next_cursor` 时，按终端提示执行 `og mr history 12 -R acme/demo --cursor "$next_cursor"`。gRPC 请求把该值原样传给 `cursor`，省略 `before` 或传 0。续读只返回同一版本的后续记录。按版本号合并各段的 `reviews` 和 `comments`，每段重复的 `snapshot` 只保留一份。
2. 没有 `next_cursor` 且 `next` 大于 0 时，用 `--before` 指定 `next`，继续读更早的版本。命令行不能同时指定 `--cursor` 和 `--before`。
3. 没有 `next_cursor` 且 `next` 为 0 时，遍历结束。

游标仅适用于原仓库、原 MR。新增快照不会改变正在续读的版本。每次请求重新检查可见性并读取当前内容，翻页期间若有人补充评审或编辑评论，可从该版本开头重新读取。单条记录超过预算时独占一页，含快照的消息仍须满足 4 MiB 的 gRPC 上限。未传 `cursor` 的旧客户端仍按完整版本读取，遇到超出预算的版本会收到 `ResourceExhausted`。

## Web 讨论分页

Web 的 Issue 和 MR 使用兼容新增的 `ListCommentPage`，旧 `ListComments` 保留。`DiscussionQuery` 指定 `repo`、`number`、`after` 和 `limit`，默认 50 条、最大 200 条，响应编码预算为 3 MiB。`DiscussionPage` 返回 `comments`、`next` 和 `more`。每页重新检查当前仓库读取权限，撤权后不能续读。

普通页按评论 ID 升序，从 `after` 之后读取。`latest=true` 时 `after` 必须为零，读取最新有界页并按升序返回，此模式的 `more=false` 表示没有更新记录。Web 把首批和最新页合并展示，保留首批游标继续加载中间缺口，界面明确提示尚未加载的部分。ID、编号和版本以十进制字符串传到浏览器，避免大整数精度丢失。SSE 的初始历史追赶和实时事件都会使 Issue 快照收敛，保留未提交草稿及已加载评论。
