<!--
[INPUT]: Web 或已登录的 og、目标仓库、Issue 编号和可读仓库的账号
[OUTPUT]: 富文本描述、附件存储与历史文件读取、标签管理、里程碑、多人指派、子任务、依赖、跨仓关联的操作与权限说明
[POS]: 补充 og 的 Issue 工作流，字段以 opengit.proto 为准
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# Issue 指派与关联

以下示例假设当前仓库为 `acme/app`。可在每条命令中加 `-R acme/app` 明确指定仓库。请用实际的 Issue 编号替换示例中的数字。

## 新建议题与标签管理

打开仓库的「议题」页，点击「新建议题」。填写标题后即可创建。描述可在富文本和 Markdown 间切换，支持标题、列表、任务清单、代码、引用、链接、HTTPS 图片和表格。详情页展示经过清洗的 Markdown。命令行和 API 仍通过 `body` 读写原文。只修改标题时保留原文。

议题和评论中上传的图片与文件默认保存在服务端数据卷的 `blobs/<附件 ID>`。实例管理员可在[系统配置 → 资源文件存储](upkeep.md#资源文件存储)中为新附件、发布附件和 Git LFS 对象统一选择本地目录或 S3 兼容服务。存量附件保留原位置。直接粘贴的 Markdown 外部图片链接仍指向原站点。

分流及以上角色可在未归档仓库中使用以下功能。

- 在列表或表单点击「标签管理」，通过弹窗创建标签、修改颜色和描述，或确认删除。名称是仓库内的标签标识。议题或合并请求仍在使用的标签无法删除。每个议题最多选择 64 个标签。
- 从下拉列表选择一个未关闭的里程碑，也可留空。编辑时保留当前已选的里程碑，即使它已经关闭。选择「无里程碑」并保存可清除关联。
- 在指派人下拉框搜索登录名并多选。候选仅包含当前已启用且对该仓库及其上游具有读取权限的个人账号。保存时服务端会重新校验权限。

`ListIssueAssignees` 要求仓库分流权限，受限令牌还需 `issues:write`。`query` 按登录名做不区分大小写的子串匹配，默认每页 50 人，最多 200 人。将响应的 `next_after` 传入下一页的 `after`，空值表示查询结束。

`PutLabel` 的可选字段 `expected_exists` 只用于写入前检查。传 `false` 创建标签时，同名标签已存在会返回 `ABORTED`。传 `true` 编辑或删除已不存在的标签会返回 `NOT_FOUND`。未传时沿用原有按名写入行为。

## 多人指派

```sh
og issue create -t "检查离线安装包" -a alice,bob
og issue assign 12 bob alice
og issue list --assignee alice
og issue view 12 --json
og issue assign 12 --clear
```

创建时也可重复传入 `-a`。每个 Issue 最多指派 32 名不同的、已启用且可读取仓库的用户。指派操作需要分流或更高角色。服务端按提交顺序保存名单，筛选可匹配任一人。指派和后续工作项更新会按现有通知偏好通知名单中的用户，操作者本人除外。

`SetAssignees` 使用当前 `version` 一次替换全部指派。空列表清空指派。版本过期时返回 `ABORTED`，需重新读取工作项后再决定是否覆盖。客户端 `og issue assign` 先调用 `GetItem` 读取版本，使用限定权限令牌时需同时具备 `issues:read` 和 `issues:write`。

`CreateIssue` 接受 `NewItem.assignees` 或旧字段 `NewItem.assignee`，二者只能指定一种。返回的 `Item.assignees` 包含完整名单，`Item.assignee` 保留第一人。旧记录按原指派人读取和筛选。使用 `og issue edit 12 -a alice` 或传入 `EditItem.assignee` 会替换整个名单，省略该字段保留原名单。MR 继续采用单人指派。

## 子任务、依赖与跨仓关联

```sh
og issue link 12 subtask 13
og issue link 13 depends-on 8 --target acme/packages
og issue link 12 related 20
og issue relations 13 --json
og issue link 13 depends-on 8 --target acme/packages --remove
```

| 类型 | 含义 | 约束 |
| --- | --- | --- |
| `subtask` | 12 包含子任务 13 | 每个子任务最多有一个父项 |
| `depends-on` | 13 依赖 `acme/packages` 的 8 | 与子任务关系一起检查环路 |
| `related` | 12 和 20 相互关联 | 从任一端建立或解除，反向重复添加只保留一条 |

三类关系都支持 `--target` 指定另一仓库，省略时默认同仓。两端都必须为 Issue，不能指向自身。子任务和依赖用于记录计划，关闭工作项时不强制检查前置项，也不自动关闭子任务。

`SetRelation` 要求两端仓库均未归档且调用者均有分流或更高角色。重复添加同一关系或删除已不存在的关系不会重复生成事件。变更会在两端分别生成 `issue.linked` 或 `issue.unlinked`，事件只记录本端编号和关系类型。关联独立于工作项版本。

`ListRelations` 从任一端查询，按当前账号和令牌范围过滤。仅当两端仓库均可读取时才返回该关联。结果中的 `repo` 和 `target` 为稳定仓库 ID，`number` 和 `other` 为各仓库内的编号。子任务和依赖保留建立时的方向，普通关联按仓库 ID 和编号排序。使用限定权限令牌时，列表读取需要 `issues:read`，写入需要 `issues:write`。
