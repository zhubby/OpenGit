<!--
[INPUT]: Web 迁入的协作历史、外部仓库的 GitHub REST 离线数据或按依赖排序的协作记录。
[OUTPUT]: 校验来源、分批导入、查询编号、处理重名和中断的操作说明。
[POS]: 和 Git 仓库迁入配合使用，归档与权限沿用目标仓库规则。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 导入第三方协作历史

迁入新仓库时，可在 [Web 导入向导](imports.md#协作历史与编号)勾选「同时导入可读取的协作历史」。Git 和 LFS 核验后才会读取第三方 API。GitLab 的 Issue 与 MR 按父项类型分开记录来源，原编号相同也能保留各自的评论。下文说明已有仓库的离线导入方式。

先创建或[导入 Git 仓库](cli.md#批量导入导出和镜像)。仓库管理员使用完整个人令牌运行下列命令。客户端从本机读文件，只连接目标 OpenGit，不需要把上游凭证交给服务端。导入前请在隔离仓库试跑并备份目标实例。

```sh
og repo import-history github.json --format github --source github.com/team/lib -R acme/lib
og repo import-status --source github.com/team/lib --limit 50 -R acme/lib --json
```

`--source` 是来源仓库的稳定标识。它与外部 ID 区分大小写，可用 1 到 200 个英文字母、数字、点、下划线、连字符和斜杠。重跑和分文件导入都要保持一致。目标仓库按稳定 ID 记录，改名后仍能查询原映射。

## GitHub 离线 JSON

把同一个仓库的 GitHub REST 响应数组按下表组成一个对象，按需合并分页结果。每组可省略，文件最大 64 MiB。客户端在分批提交前校验每条记录提供的 `url`。评论和评审还须提供同一来源的父项 URL。父项编号取自路径中的正整数，查询参数不参与解析。来源写作 `github.com/所有者/仓库`，自建 GitHub 使用对应主机名。

| 数组名 | 对应的 GitHub 数据 | 导入规则 |
|---|---|---|
| `labels` | 仓库标签 | 按名称复用，保留已有颜色和说明 |
| `milestones` | 里程碑 | 保留描述和关闭状态，同名时保留本地定义 |
| `issues` | Issue 列表 | 含 `pull_request` 的条目只作占位，须在同一文件提供对应的 `pulls` 条目 |
| `pulls` | Pull Request 列表 | 使用 PR 自身的 ID，转换为历史 MR，保留分支、草稿及合并状态 |
| `comments` | Issue 和 PR 的普通评论 | 按 `issue_url` 解析原编号 |
| `reviews` | PR 已提交的评审 | 按 `pull_request_url` 解析原编号，保留结论、说明和提交 ID |

例如，以下文件会把评论关联到来源仓库的第 7 号工单。

```json
{
  "issues": [
    {"id":301,"number":7,"title":"修复导出","body":"保留换行","state":"open","user":{"login":"alice","id":42},"created_at":"2026-01-02T00:00:00Z"}
  ],
  "comments": [
    {"id":402,"issue_url":"https://api.github.com/repos/team/lib/issues/7","body":"已复现","user":{"login":"bob","id":51},"created_at":"2026-01-03T00:00:00Z"}
  ]
}
```

GitHub 时间按 RFC 3339 解析为 Unix 秒。已删除账号缺少登录名时显示为 `ghost`。本次支持表中六类记录。行内评审线程、附件、指派关系、CI 状态和 Release 需另行处理。导入保留正文中的外部链接和 `#编号` 原文。

## 其他平台的 JSON Lines

默认格式为 `jsonl`。每行一个 [HistoryRecord](../proto/opengit.proto)，使用下划线字段名、数字形式的 Unix 秒和编号，外部 ID 用字符串。先写标签和里程碑，再写 Issue、MR，最后写评论与评审。来源的 Issue 和 MR 共用编号空间。若原平台分开计数，转换时为两类工作项分配不冲突的来源编号，并对评论和评审使用相同映射。

```jsonl
{"kind":"label","external_id":"l1","title":"bug","color":"ff0000"}
{"kind":"issue","external_id":"i7","number":7,"author":"alice","author_id":"42","created":1767312000,"title":"修复导出","state":"open","labels":["bug"]}
{"kind":"mr","external_id":"p8","number":8,"author":"bob","created":1767312001,"title":"补齐测试","state":"closed","head":"fix","base":"main"}
{"kind":"comment","external_id":"c1","number":7,"author":"bob","created":1767312002,"body":"已复现"}
{"kind":"review","external_id":"r1","number":8,"author":"alice","created":1767312003,"verdict":"comment","body":"需补充测试"}
```

```sh
og repo import-history records.jsonl --source internal/team/lib --batch-size 50 -R acme/lib --json
og repo import-status --source internal/team/lib --after 0 --limit 50 -R acme/lib --json
```

- 工作项、评论和评审需要正数 `number`、`created` 和非空 `author`。工作项标题小于 512 字节，正文最多 64 KiB。状态为 `open`、`closed`，MR 也可为 `merged`。评审结论可为 `approve`、`changes`、`comment` 或 `dismissed`。
- `ImportHistory` 每批最多 100 条、编码后最多 1 MiB。客户端默认每批 50 条，也会按字节拆分。每批单独提交，返回新增数和跳过数。某批失败时该批全部回滚，先前成功的批次保留。修复后重跑相同命令即可续传。
- 同一目标仓库按来源、类别、外部 ID 和记录摘要去重。内容相同跳过，内容变化或来源编号冲突返回 `AlreadyExists`。不要为绕过冲突而改变来源。评论或评审找不到已导入的父项时拒绝写入。
- `ListHistoryMappings` 按 `seq` 升序返回，下一页将末项 `seq` 传给 `--after`。响应含外部 ID、原编号、本地编号、评论或评审记录 ID、原作者、作者 ID 和创建时间。归档后仍可查询，写入须先解除归档。
- 历史作者显示为 `external:来源:登录名`，不会创建账号、继承本地同名身份或收到本地权限。导入不会触发提及通知、自动关单或 Git 写操作。新增记录的批次写入访问审计。历史 MR 保留供查阅，不能修改工作项或参与合并，历史审批不会放行本地 MR。
- `og repo export --metadata` 使用带类别的仓库导出格式。它和上述输入格式不同。完整迁移 OpenGit 实例请使用[停服备份和恢复](database.md)。
