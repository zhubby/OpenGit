<!--
[INPUT]: OpenGit 项目、列、迭代、卡片接口、Admin 项目管理与 og 命令。
[OUTPUT]: 个人与组织入口范围、跨仓看板操作、普通与管理员权限、分页、响应大小和删除语义。
[POS]: 供项目所有者、组织成员和 gRPC 调用方查阅。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 跨仓项目与迭代

项目把不同仓库的 Issue 和 MR 放到同一块看板。列用于跟踪状态，迭代用于安排时间。移动卡片不会修改原工作项的状态、里程碑或审批结果。

## 从详情页进入项目

登录后打开自己的个人资料，点击用户名下的「项目」，只会看到自己的个人项目。在组织概览点击「项目」，只会看到该组织的项目。直接打开 `/projects` 可以查看本人和已加入组织的项目。

在列表中切换「开放中」和「已关闭」，或加载下一页，都会保留当前所有者。筛选框只匹配已加载项目的名称、所有者和说明。从详情页进入后，「新建项目」会锁定当前所有者。个人项目由本人创建，组织项目由组织所有者创建。

打开项目后，点击看板上方的「项目」可回到该所有者对应状态的列表。点击列标题旁的加号可向该列添加议题或合并请求。填写仓库名和编号，可附加备注。点击卡片标题打开原工作项，用卡片下方的下拉菜单移动卡片。看板支持按标题、仓库、编号、备注或标签筛选已加载的卡片。只读成员和已关闭的项目没有写入操作。

## 谁可以访问

所有项目接口都需要完整个人令牌。普通项目接口可以使用 `owner/name` 或项目 ID。项目名在同一所有者下唯一，自动转为小写。组织改名后用新地址或原项目 ID 访问。普通项目和看板权限如下。

| 资源 | 读取 | 修改 |
|---|---|---|
| 个人项目 | 本人 | 本人 |
| 组织项目 | 组织成员 | 组织所有者 |
| 项目中的卡片与备注 | 能查看项目且能读取对应仓库 | 能管理项目且能读取对应仓库 |

每次读取卡片时重新检查仓库权限。失去仓库访问权后，卡片及其备注不再返回。项目名称和简介对项目读者和实例管理员可见，应避免在这些字段中写入仅部分成员可读的仓库信息。

实例管理员可以通过 [Admin → 项目管理](auth.md#组织管理项目管理与用户管理) 为已启用的个人账号或组织新建项目，编辑任意项目的名称和简介，关闭、重新打开或删除项目。勾选「包含已关闭」可以同时查找开放和已关闭的项目。这些操作均需二次确认，删除时还要输入完整的 `owner/name`。管理权限本身不授予看板或仓库内容的读写权。

## 建立发布看板

下面假设当前用户是组织 `acme` 的所有者，能读取 `acme/api` 的 Issue 12 和 `acme/lib` 的 MR 7。省略 `--owner` 即创建个人项目。脚本用 jq 从 JSON 响应中提取 ID。

```sh
og project create launch --owner acme --description "发布计划"
board=acme/launch
og project column list "$board"
og project column create "$board" Review
sprint=$(og project iteration create "$board" sprint-1 --start 1798761600 --end 1799971200 --json | jq -r .id)
card=$(og project item add "$board" acme/api 12 --column 1 --iteration "$sprint" --json | jq -r .id)
og project item add "$board" acme/lib 7 --column 2
og project item edit "$board" "$card" --column 2 --position 0 --note "已开始联调"
og project item list "$board" --column 2 --iteration "$sprint"
og project item list "$board" --iteration 0
```

默认列为 Todo、In Progress、Done，ID 分别为 1、2、3。同一工作项在同一项目中最多加入一次。每个项目最多有 200 列和 200 个迭代。列名和迭代名分别在项目内唯一，上限 256 字节。项目描述和卡片备注各不超过 8192 字节。

## 修改排期与分页

迭代按开始时间和 ID 排序。时间使用非负 Unix 秒，包含开始时刻，不含结束时刻，结束时间必须大于开始时间。卡片最多关联本项目的一个迭代。省略迭代筛选会包含所有卡片，传 0 仅列未排期的卡片。修改卡片时省略迭代会保留原排期，传 0 取消排期。

```sh
og project iteration list "$board" --json
og project iteration edit "$board" "$sprint" --version 1 --end 1800057600
og project item edit "$board" "$card" --iteration 0
og project iteration delete "$board" "$sprint" --yes
```

- `UpdateProject` 和 `UpdateProjectIteration` 分别校验项目版本和迭代版本。版本冲突返回 `Aborted`，重新读取后再合并修改。
- `ListProjects` 默认列开放项目，`--closed` 只列已关闭项目。翻页时把上一页末项的 `cursor` 传给 `--after`。
- 新增、更新或列出卡片时，若单张卡片编码超过 3 MiB，响应会省略内嵌的 `item`。卡片备注、仓库和编号仍会返回，可用 `repo` 和 `number` 调用 `GetItem` 单独读取工作项。
- `ListProjectItems` 按位置和卡片 ID 升序排列，先过滤无权访问的卡片再分页。翻页时保持列和迭代筛选不变，传入末张可见卡片的 `id`。一页最多 200 张，内容过大时会提前结束该页，继续取到空页为止。游标失效时从头读取。

## 关闭与删除

`og project close` 暂停列、迭代与卡片修改，`og project reopen` 恢复写入。删除列或迭代之前要移走所有相关卡片，包含当前用户不可见的卡片。可请同时拥有项目管理权和相应仓库读取权的用户处理。

`og project item delete` 移除单张卡片。`og project delete` 连同列、迭代、卡片和备注一起删除整个项目。两者均要求 `--yes`，原始工作项仍保留。删除组织前必须先处理该组织的全部项目，包括已关闭的项目。
