<!--
[INPUT]: 仓库讨论区协议、仓库角色和 og discussion 命令
[OUTPUT]: Web 导航、分类、发帖、搜索、回复、采纳、版本冲突与权限说明
[POS]: 供仓库读者、分流人员和自动化调用方查阅
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 仓库讨论区

用 `og discussion` 在仓库内提问、讨论方案和标记答案。讨论和回复各自使用创建事件的 ID，不占用 Issue 或 MR 的编号。命令默认从 Git origin 定位仓库，也可以用 `-R owner/repo` 指定。下例在已配置 origin 的仓库中运行，用 jq 读取 JSON 字段。

## 在网页中参与讨论

打开仓库的「讨论区」，按分类和「进行中」「已关闭」筛选，或搜索主题、正文及回复。点击「发起讨论」，选择分类并填写标题和内容，发布后直接进入主题。内建的 `general` 在中文界面显示为「常规」，自定义分类保留原名。

在主题下撰写回复，或点击某条留言的「回复」引用它。点击引用可跳回原回复。用「编辑」在原处修改自己的回复，删除前需确认。主题作者或分流及以上角色可编辑、关闭或重新打开讨论。已关闭的讨论会隐藏回复框，归档仓库仅供阅读。

## 提问和回复

每个仓库都有不可删除的 `general` 分类。分流人员及以上角色还可以创建自定义分类。已有分类可直接使用，主题和回复正文支持多行文本。

```sh
og discussion category list
og discussion category create 帮助
topic=$(og discussion create -c 帮助 -t '如何验证备份？' -b '迁移后需要检查哪些数据？' --json | jq -r .id)
og discussion view "$topic"
reply=$(og discussion reply "$topic" -b '恢复到空目录，再执行 verify。' --json | jq -r .id)
og discussion reply "$topic" --reply-to "$reply" -b '验证通过，感谢！'
og discussion replies "$topic" --json
```

`reply` 默认直接回复主题。`--reply-to` 只能指向同一仓库、同一主题中的现有回复。回复列表按创建顺序平铺，`reply_to` 为 0 表示直接回复主题。

## 采纳答案和关闭讨论

主题作者和分流人员可以采纳一条现有回复，改选另一条或撤销采纳。主题的 `answer` 字段保存回复 ID，0 代表未采纳。关闭后仍可读取讨论，编辑、回复和调整答案前需重开。

```sh
og discussion view "$topic" --json
og discussion answer "$topic" "$reply" --version 3
og discussion close "$topic" --version 4
og discussion reopen "$topic" --version 5
og discussion unanswer "$topic" --version 6
og discussion edit "$topic" --version 7 -c general -t '迁移后的备份校验'
og discussion edit-reply "$topic" "$reply" --version 1 -b '先在隔离目录恢复，再执行 verify。'
og discussion category delete 帮助 --yes
```

示例假设上一步恰好创建了一个主题和两条回复，期间没有其他写入。主题与回复的版本都从 1 开始。新增、编辑或删除回复也会递增主题版本，避免读者确认答案或删除讨论时遗漏新的内容。编辑和删除回复时传回复本身的版本。版本过期会返回 `Aborted`，请用 `view` 和 `replies` 重新核对内容。

## 搜索和分页

```sh
og discussion list --state all --search 'verify' --limit 10
og discussion list --category general --after 123 --limit 10
og discussion replies "$topic" --after 130 --limit 10
```

`list` 默认只列开放主题，`--state` 可选 `open`、`closed` 或 `all`。搜索在标题、正文和回复中查找字面子串，返回匹配的主题。多个回复命中时同一主题只返回一次。大小写转换按当前数据库的 `lower` 规则执行。搜索词最多 512 字节。

两种列表按 ID 递增。下一页的 `--after` 使用上一页最后一条记录的 ID，并保留原筛选条件。命令行默认每页 30 条，最多 50 条。`--json` 输出数组。分类总数含默认分类最多 200 个，分类名最多 80 字节。主题标题最多 512 字节，主题和回复正文各最多 64 KiB，均不可为空。

## 权限与删除

| 操作 | 所需仓库权限 |
|---|---|
| 查看、发起讨论和回复 | 读取及以上 |
| 管理分类 | 分流及以上，删除时分类必须为空 |
| 编辑主题、采纳和撤销答案、关闭和重开 | 主题作者或分流及以上 |
| 编辑回复 | 回复作者 |
| 删除回复 | 回复作者或分流及以上 |
| 删除整个主题及其回复 | 分流及以上，普通作者只能删除没有他人回复的自己的主题 |

所有删除命令都需要 `--yes`。用 `og discussion delete-reply TOPIC REPLY --version N --yes` 删除单条回复。已采纳的回复需要先撤销采纳才能编辑或删除，有子回复的回复不能单独删除。用 `og discussion delete TOPIC --version N --yes` 删除整个主题时，其下所有回复一并删除。归档仓库中的讨论只读。

显式限定范围的令牌读取时需要 `issues:read`，写入时需要 `issues:write`，同时受令牌的仓库和角色限制。仅有写权限时，更新主题的响应只填仓库 ID、主题 ID 和新版本号。`og discussion` 此时仅显示更新回执，JSON 仅含这三个字段。仓库事件以 `discussion.` 开头，`number` 为 0。主题作者会收到回复通知，回复作者会收到直接回复、采纳或撤销采纳的通知。正文支持 `@登录名` 提及。通知沿用仓库订阅、静音和当前访问权限，撤销权限后不再返回该仓库的通知。

## gRPC 对照

[协议入口](../proto/opengit.proto)列出讨论接口，源码中的消息定义位于 `forum.proto`。现有 `Discussion` 消息仍用于工作项及提交评论。

- 分类使用 `ListForumCategories`、`CreateForumCategory` 和 `DeleteForumCategory`。
- 主题使用 `ListForumTopics`、`GetForumTopic`、`CreateForumTopic`、`UpdateForumTopic` 和 `DeleteForumTopic`。更新一次只能选择编辑内容、切换关闭状态或调整答案其中一项。显式传 `answer=0` 撤销采纳。
- 回复使用 `ListForumReplies`、`CreateForumReply`、`UpdateForumReply` 和 `DeleteForumReply`。
- 两种分页 RPC 的 `limit=0` 默认返回至多 50 条。`ForumQuery.closed` 省略时包含全部状态。
