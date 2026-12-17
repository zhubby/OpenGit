<!--
[INPUT]: 目标仓库、MR 编号、版本上界、版本内续读游标和每页版本数。
[OUTPUT]: 回看源提交、目标提交、评审决定与行内讨论的操作步骤。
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
- 行内评论按文件路径、行号和源提交定位。只有父评论编号的回复会跟随所属行内讨论。评论显示当前编辑内容和解决状态。`outdated` 沿用 `ListComments` 的判断，表示评论所带的提交与当前源提交不一致。无提交编号的回复需查看父评论的状态。
- 普通评论用 `og mr view 12 --comments` 查看。用 `og mr reviews 12` 查看全部评审决定，包括没有对应本地快照的[历史导入](history.md)记录。没有本地快照的 MR 返回空版本列表。

## gRPC 和 JSON 分页

[协议](../proto/opengit.proto)中的 `ReviewHistoryQuery` 接收 `repo`、`number`、`before`、`limit` 和可选的 `cursor`。首次查询省略 `before` 或传 0。每页默认 50 个版本，`og` 支持用 `-L` 或 `--limit` 指定 1 到 200。

`--json` 保留完整的 `ReviewHistory` 对象。按版本降序遍历 `versions`，每项包含 `snapshot`、按写入顺序排列的 `reviews` 和按评论编号升序排列的 `comments`。服务端按约 3 MiB 的预算提前分页，优先返回完整版本。

从 1.6.1 开始，`og mr history` 自动启用版本内分段。直接调用 `ListReviewHistory` 时，首次查询和每次用 `before` 翻页都要显式传 `cursor=""` 才能启用。按以下顺序判断下一页。

1. 有 `next_cursor` 时，按终端提示执行 `og mr history 12 -R acme/demo --cursor "$next_cursor"`。gRPC 请求把该值原样传给 `cursor`，省略 `before` 或传 0。续读只返回同一版本的后续记录。按版本号合并各段的 `reviews` 和 `comments`，每段重复的 `snapshot` 只保留一份。
2. 没有 `next_cursor` 且 `next` 大于 0 时，用 `--before` 指定 `next`，继续读更早的版本。命令行不能同时指定 `--cursor` 和 `--before`。
3. 没有 `next_cursor` 且 `next` 为 0 时，遍历结束。

游标仅适用于原仓库、原 MR。新增快照不会改变正在续读的版本。每次请求重新检查可见性并读取当前内容，翻页期间若有人补充评审或编辑评论，可从该版本开头重新读取。单条记录超过预算时独占一页，含快照的消息仍须满足 4 MiB 的 gRPC 上限。未传 `cursor` 的旧客户端仍按完整版本读取，遇到超出预算的版本会收到 `ResourceExhausted`。
