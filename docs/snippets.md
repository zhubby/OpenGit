<!--
[INPUT]: OpenGit 代码片段接口、仓库权限与 og snippet 命令。
[OUTPUT]: 个人和共享片段的创建、检索、历史、编辑和删除流程。
[POS]: 供命令行用户和 gRPC 调用方查阅。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 代码片段

用 `og snippet` 保存一组 UTF-8 文本文件，例如一段示例代码和对应说明。片段存放在 OpenGit 数据库中，不会改动 Git 分支或工作树。实例备份包含个人片段、共享片段和历史版本，单独克隆 Git 仓库不会复制这些内容。

## 选择可见范围

命令默认操作当前用户的**个人私有片段**。即使在 Git 仓库目录内运行，也不会自动读取 origin 来选择仓库。要操作**仓库共享片段**，每条命令都显式加上 `-R owner/repo` 或 `-R 仓库ID`。显式指定空仓库名会报错。创建后不能切换范围。

| 范围 | 读取、检索和历史 | 创建、编辑和删除 |
|---|---|---|
| 个人 | 仅本人使用完整个人令牌 | 同左 |
| 仓库 | 至少有仓库读取权限 | 至少有仓库写入权限，仓库未归档 |

仓库片段由所有有写权限的成员共同维护。片段随仓库改名和转移，所有版本都按当前权限读取。撤权或仓库软删除后无法继续读取。归档时仍可查看和检索。仓库片段变更产生 `snippet.created`、`snippet.updated` 和 `snippet.deleted` 事件，详情只含片段 ID。个人片段不产生仓库事件。

使用带操作范围的令牌访问仓库时，读取需 `code:read`，写入需 `code:write`。只修改标题或只替换文件时，响应会包含保留的内容，因此还需 `code:read`。

## 创建、修改和读取

以下示例需要本地文件 `main.rs` 和 `说明.md`，用 jq 提取服务端生成的片段 ID。

```sh
id=$(og snippet create -t "运行示例" -f main.rs -f 说明.md --json | jq -r .id)
og snippet list -q 'fn main'
og snippet view "$id"
og snippet edit "$id" --version 1 -t "运行示例与说明"
og snippet edit "$id" --version 2 -f main.rs
og snippet history "$id"
og snippet view "$id" --version 1 --json
```

`-f` 可多次指定，文件名取本地路径末段。编辑时省略 `-f` 保留全部文件。传入任何 `-f` 都会替换整组文件，未再次提供的文件仅保留在旧版本中。上例的第三版只有 `main.rs`。每次编辑都生成一个新版本，原作者记录在 `owner`，本次编辑者记录在 `editor`。文本输出过滤终端控制字符，脚本可从 `--json` 输出的 `files[].content` 读取原文。

向已有仓库共享片段并核对内容可执行以下命令。

```sh
shared=$(og snippet create -R acme/api -t "接口示例" -f main.rs --json | jq -r .id)
og snippet list -R acme/api -q '接口' -L 20
og snippet view -R acme/api "$shared"
```

## 版本冲突与删除

编辑和删除必须提供当前版本号，冲突返回 `Aborted`。先用 `view` 重新读取最新版本，确认并合并改动后再提交。删除还须加 `--yes`，会删除片段及其全部历史。以下命令只适用于确认要清理前例个人片段且其最新版本为 3 的情况。

```sh
og snippet delete "$id" --version 3 --yes
```

## gRPC、分页和大小限制

- `CreateSnippet`、`GetSnippet`、`UpdateSnippet`、`DeleteSnippet` 均用 `repo` 指定范围，留空表示个人。读取时版本为 0 表示最新版本。
- `ListSnippets` 按 ID 升序，仅检索当前版本的标题、文件名和文件内容。查询为区分大小写的字面量，最多 512 字节，留空列出全部。下一页用上页末项的 `id` 作为 `--after`。
- `ListSnippetVersions` 按版本号升序，下一页传上页末项的 `version` 作为 `--after`。两种列表都只返回摘要，默认每页 50 条，最多 200 条。翻页时保持范围和查询条件不变，内容可能随并发修改而变化。
- 标题非空白，长度至多 512 字节，不能含控制字符。每个版本包含 1 到 16 个文件，正文合计最多 256 KiB，不能含 NUL。
- 文件名长度为 1 到 255 字节，不能带首尾空白、目录分隔符、冒号或控制字符，也不能为 `.` 或 `..`。同一片段内的文件名忽略 ASCII 字母大小写后必须唯一。
