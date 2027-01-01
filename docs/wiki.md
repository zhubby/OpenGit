<!--
[INPUT]: 仓库权限、Markdown 页面、修订记录和导出目录。
[OUTPUT]: Web 页面目录、预览与 og wiki 使用步骤、版本条件、删除恢复与导出格式。
[POS]: 仓库成员和 gRPC 集成方的 Wiki 操作指南。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 仓库 Wiki

Wiki 随仓库授权和备份。页面以相对路径标识，正文按 UTF-8 Markdown 保存。所有命令都支持 `-R owner/repo`，在已配置 Git origin 的仓库目录可以省略。自动化调用可加 `--json`。

## 在网页中阅读和编辑

从仓库导航打开「Wiki」。在目录中输入关键词，可按路径、标题和正文检索。结果区分大小写。点击「加载更多」沿用当前快照，重新搜索会读取最新内容。

有写入权限时，点击「新建页面」，填写路径和标题，在 Markdown 和「预览」之间切换，再点击「创建页面」。创建后可修改标题和正文，路径保持不变。

在详情页的「版本历史」中选择旧版本，可先查看当时的标题和正文。要恢复该版，点击「恢复此版本」并确认。若页面已被删除，在目录中勾选「包含已删除的页面」，打开对应页面并选择删除前的版本。删除记录本身不能用来恢复。

## 编写和检索

```sh
og wiki put 运维/部署 -t 部署指南 --file guide.md -R alice/demo
og wiki view 运维/部署 -R alice/demo
og wiki put 运维/部署 -t 部署指南 --file revised.md --version 1 -R alice/demo
og wiki list -q 部署 -L 10 --json -R alice/demo
```

- `put` 用 `--file -` 读取标准输入，也可以用 `-b` 传入短正文。标题不能为空，最多 512 字节。正文最多 256 KiB。
- 路径区分大小写，最多 512 字节。用 `/` 分层，每段为 1 到 128 字节，允许字母、汉字、数字、连字符、下划线、点和空格。每段开头、结尾都不能是点或空格。
- 首次写入时省略 `--version`。更新时用当前版本号替换整页。版本已变化会返回 `Aborted`，请重新阅读并合并改动。
- `list -q` 在当前页面的路径、标题和正文中查找区分大小写的字面量，结果只返回摘要。顺序按各页最后一次修订从早到晚排列。列表默认每次 50 项，最多 200 项。续页保留筛选条件，将返回的 `next` 和 `snapshot` 分别传给 `--after` 和 `--snapshot`。当 `next` 为 0 时结束。

## 删除和恢复

```sh
og wiki delete 运维/部署 --version 2 --yes -R alice/demo
og wiki list --include-deleted -R alice/demo
og wiki history 运维/部署 -R alice/demo
og wiki view 运维/部署 --version 1 -R alice/demo
og wiki restore 运维/部署 --version 3 --from 1 -R alice/demo
```

删除会追加一条保留标题的空正文记录，路径继续保留。通常的查看、列表和导出会跳过已删除页面。能读取仓库的人依然可以查阅旧版正文，删除页面不能擦除已泄露的凭据。历史从新到旧排列，续页用 `--before` 传入返回的非零 `next`。

`restore` 也适用于未删除的页面。上例在当前版本 3 的基础上，把第 1 版的标题和正文复制到第 4 版，原有修订都保留。恢复来源必须早于当前版本，不能选择删除记录。

## 导出 Markdown

```sh
og wiki export wiki-copy -R alice/demo
```

目标必须是新目录，父目录需要已存在。命令从同一快照分批读取当前页面，每批最多 10 篇。各批都会复核仓库权限。全部写入成功后才把临时目录移到目标位置。已有文件、目录或同名符号链接会使导出失败。

导出目录包含编号文件 `000001.md`、`000002.md` 等和一份 `manifest.jsonl`。每个 Markdown 文件原样保留一篇正文。清单每行记录文件名、原始路径、标题、仓库 ID、快照序号、页面版本、作者、时间、操作和恢复来源。编号文件名可以避免路径穿越和大小写冲突，正文中的相对链接会保持原文。需要保留全部历史和已删除页面时，使用[实例备份](operations.md)。

## 权限和接口

| 操作 | 仓库最低角色 | 显式限定令牌所需权限 | gRPC 方法 |
|---|---|---|---|
| 查看、检索、历史、导出 | 读取 | `code:read` | `GetWikiPage`、`ListWikiPages`、`ListWikiHistory` |
| 新建、编辑、删除、恢复 | 写入 | `code:write` | `PutWikiPage`、`DeleteWikiPage`、`RestoreWikiPage` |

只写令牌的写入响应会将标题和正文留空。归档仓库保留读取和导出能力。移除最后一条仓库授权后，旧令牌也不能继续读取私有页面或历史。写入会生成 `wiki.created`、`wiki.updated`、`wiki.deleted` 或 `wiki.restored` 仓库事件。事件详情仅含页面路径。

[协议入口](../proto/opengit.proto)中的 `ListWikiPages` 设置 `include_body=true` 后可直接获取正文，导出命令使用此机制。时间均为 Unix 秒。
