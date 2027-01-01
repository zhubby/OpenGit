<!--
[INPUT]: opengit.v1 的固定基线描述符、当前 Protobuf、Rust 服务、Go SDK、og 与 Web BFF。
[OUTPUT]: 已发布基线、1.18.6 站点协议、部署配置、系统配置、资源文件存储、测试邮件与组织、项目、仓库、用户管理 RPC 的适用范围、错误、能力、分页、幂等、浏览器连接与订阅并发、请求限频、事件恢复和可复跑的验收入口。
[POS]: 客户端接入与版本回归共用，字段定义以 proto/ 为准。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# Protocol 契约与兼容矩阵

## 版本和证据

1.18.1 继续使用 [opengit.v1.OpenGit](../proto/opengit.proto)。仓库没有正式的 1.17 标签，选取自托管验收后的提交 `6a714a95d4eb644fbff2d53aaaf2f8af9c02f6e4` 作为 1.17 源码基线。该提交的 Go 绑定目录 `sdk/go/opengit/v1` 对应 Git tree `6296e3e5563050dd6665ce710d432ce14754eb4a`。基线的 Cargo 版本为 `1.14.11`，格式 33。

正式版 1.18.5 使用格式 35，提供 237 个 RPC。1.18.6 使用格式 36，移除 `ResolveMappedUser` 和 `ExchangeMappedToken`，新增七个[站点 RPC](auth.md#codehub-站点用户映射)，共 242 个 RPC。依赖单仓委托的客户端须升级并重新授权。

当前源码新增 `SendTestEmail`、四项用户管理、四项仓库管理、五项组织与项目管理、三项[系统配置](upkeep.md#系统配置与限流)、两项[部署配置](upkeep.md#部署配置)和三项[资源文件存储](upkeep.md#资源文件存储) RPC，数据格式仍为 36。运行 `python3 packaging/check-candidate.py --self-test` 可核对 264 个 RPC、当前描述符、两库历史迁移摘要及格式 36 的追加迁移。客户端应按能力协商，不能用构建版本推断 RPC 是否可用。

`GetDeploymentSettings(Empty)` 返回 Core 保存的设置、当前使用的额外 Webhook 源和运行快照。快照中的 `active` 表示实际监听端口与证书组，`applied` 是启动时采用的覆盖值。`UpdateDeploymentSettings(DeploymentPatch)` 每次以同一 Core 版本更新 `network` 或 `webhooks` 一组，旧版本返回 `ABORTED`。两者只接受具备完整权限的实例管理员。Web 的导入来源和对外入口使用独立的本地版本。

| 客户端或检查 | 对端 | 实际覆盖 | 回归入口 |
| --- | --- | --- | --- |
| 1.17 描述符 | 当前 Rust 生成描述符 | 235 个原有 RPC、264 个顶层消息、1188 个顶层字段，另递归核对嵌套声明 | [compatibility.rs](../crates/proto/src/compatibility.rs) |
| 1.17 的 og 与配套 Git 适配器 | 当前 Core | 激活与身份、仓库与组织、克隆、推送、拉取后核对文件、Issue、MR、评审与撤权、Release 附件 | [双向进程测试](../tests/scenarios/protocol_matrix.rs) |
| 当前 og、Git 适配器与生成客户端 | 1.17 Core | 同一条[协作流程](../tests/scenarios/og.rs)，另检查旧服务缺少元数据及站点映射与换发 RPC | [双版本脚本](../tests/protocol-compat.sh) |
| 当前 Rust 客户端 | 当前 Core，SQLite 和 PostgreSQL | 请求与错误元数据、权限、事件与回执，另测分页、恢复、降权和跨仓回放 | [journeys](../tests/journeys.rs)、[PostgreSQL 门禁](../packaging/check-postgres.sh) |
| 当前 Go SDK | 当前 Core | 生成检查、ProtoJSON 往返、身份与能力、回执、文件与 Raw 流逐字节比较 | [SDK 联调](../sdk/go/core_test.go) |
| 当前 Web BFF | 当前 TLS Core | 项目续页、建仓和评论重试、角色、事件回放与慢读恢复 | [真实套件](../web/scripts/test-integration.mjs) |
| Web 纯投影 | 新旧响应样本 | 缺少元数据、错误码、数值、二进制及旧单人指派字段 | [投影测试](../web/tests/protocol-projection.spec.ts) |

双向进程测试使用各自新建的 SQLite 数据卷。它验证客户端和服务互通，不使用旧服务打开已升级的数据卷。Go 联调使用本机明文回环，TLS 另有 SDK 单测。旧版 Go SDK 与 Web 没有参与双向进程测试。生产 HTTPS、PostgreSQL Compose 全栈以及跨环境恢复属于后续验收，见[稳定版计划](plans/2026-12-31-009-feat-opengit-1-18-stability-plan.md)。

## 握手、身份与能力

1. 匿名调用 `Health` 检查 `ready`、`version` 和 `instance_fingerprint`。已登录客户端用 `GetTokenIdentity` 核对令牌身份、状态和到期时间。过期令牌仅能自查且能力为空，撤销或账号禁用后自查也会失败。
2. 调用 `GetCapabilities` 核对 `protocol_version=opengit.v1` 和实例指纹。访问仓库时传 `repo` 并检查返回的稳定 ID、角色、scope 和能力。实例级结果不能替代仓库授权。服务逐次校验，缓存的能力不会延长授权。
3. CodeHub 接入需要 `site.manage`、`GetSiteIntegration` 与[站点用户映射](auth.md#codehub-站点用户映射)协议。站点凭据必须为角色 1、服务身份、不限仓库且仅含 `code:read` 与 `site:manage`。旧的单仓协议已移除，能力缺失或返回 `UNIMPLEMENTED` 时拒绝接入。

## 请求和错误

进入 [Core 业务处理](../crates/core/src/protocol.rs) 的请求接受 1 至 96 个 ASCII 字母、数字或 `._-` 组成的 `x-request-id`。缺失或非法时 Core 生成 32 位十六进制值。成功响应和流的初始 metadata 带请求 ID 和 `x-opengit-server-version`。失败还带 `x-opengit-error-code`（大写 gRPC 状态名）与 `x-opengit-retryable`（`true` 或 `false`）。流开始后出现的业务错误在 trailers 中沿用开流 ID。旧服务、未知 RPC、连接或解码故障可能没有这些字段。

[Web 统一错误映射](../web/lib/api/opengit.ts) 使用 gRPC 状态，不向浏览器透传内部消息。JSON 错误的 `error.requestId` 与 HTTP `x-request-id` 一致，优先采用有效的上游标识，否则使用本次 HTTP 请求标识。CLI 的 gRPC 失败诊断会附上有效的 `request_id`。追踪标识不能替代幂等键。

| gRPC 状态 | HTTP | JSON error.code | 可退避重试 |
| --- | ---: | --- | --- |
| `UNAUTHENTICATED` | 401 | `UNAUTHORIZED` | 否 |
| `PERMISSION_DENIED` | 403 | `FORBIDDEN` | 否 |
| `NOT_FOUND` | 404 | `NOT_FOUND` | 否，私有资源不可见也可能返回此码 |
| `INVALID_ARGUMENT` | 400 | `BAD_REQUEST` | 否 |
| `ALREADY_EXISTS`、`ABORTED` | 409 | `CONFLICT` | 否，核对版本或幂等键 |
| `OUT_OF_RANGE` | 409 | `CONFLICT`，附 `resyncRequired=true` | 否，重新获取快照 |
| `FAILED_PRECONDITION` | 412 | `PRECONDITION_FAILED` | 否 |
| `UNIMPLEMENTED` | 501 | `UPSTREAM_NOT_IMPLEMENTED` | 否 |
| `RESOURCE_EXHAUSTED` | 429 | `UPSTREAM_UNAVAILABLE` | 是 |
| `UNAVAILABLE` | 503 | `UPSTREAM_UNAVAILABLE` | 是 |
| `DEADLINE_EXCEEDED` | 504 | `UPSTREAM_UNAVAILABLE` | 是 |
| 其他或未知上游错误 | 502 | `UPSTREAM_UNAVAILABLE` | 否 |

旧服务缺少重试标志时按表处理。上游明确返回 `false` 会关闭重试，`true` 不能扩大可重试范围。状态只反映故障性质，写入结果未知时先核对回执。已开流的 SSE 使用下文的控制帧。

## 字段投影

| 数据 | Go 和 Rust | ProtoJSON、og 与 Web |
| --- | --- | --- |
| 64 位整数 | 原生有符号或无符号整数 | ProtoJSON 与 `og api` 用十进制字符串。专用 `og --json` 子命令保留现有数字类型。Web 的 ID、版本、游标及计数保留字符串，拒绝不安全的 JS 数字和超出字段范围的值 |
| bytes | 原始字节 | ProtoJSON 和 Web 代码的 `dataBase64` 使用 Base64。下载、归档和 Git 流直接传输字节 |
| 时间 | 默认 Unix 秒 | 沿用字段单位。监控的 `started_unix_nano` 和 `sampled_unix_nano` 为纳秒，耗时按后缀解释 |
| 流式文件 | `ReadRaw` 首帧是元数据，此后为内容块 | 拼接后按大小和摘要核验。中断或终态错误时丢弃不完整结果，不能按成功处理 |
| Issue 指派 | 优先使用非空 `assignees` | 旧数据只有 `assignee` 时投影为单元素列表。两者均空表示未指派 |

边界样本包括 `9007199254740993`、`9223372036854775807` 和 `18446744073709551615`。最后一个仅适用于 uint64。见 [Go 往返测试](../sdk/go/protocol_test.go) 与 [Web 投影](../web/lib/opengit/contracts.ts)。

## 分页与失效

普通数值分页从 0 开始，使用通用 limit 的接口默认 50、最多 200。保持原身份、查询和排序条件，按每个接口返回的位置继续。普通列表每次按当前权限过滤，不能当作固定快照。

| 接口 | 下一页的输入与结束条件 |
| --- | --- |
| `ListUsers`、`AdminListUsers` | `after` 是按用户名排序的偏移量，按已返回的用户数累加 |
| `AdminListOrganizations`、`AdminListProjects` | 保留筛选条件，把 `next_after` 回传给 `after`。组织按名称分页，空串结束。项目按创建顺序分页，0 结束 |
| `AdminListRepositories` | 按仓库行号升序，保留 `query`、`owner` 和 `state`，把 `next_after` 回传给 `after`，0 结束 |
| `ListRepositories`、`ListProjects` | 回传末项 `cursor`，空页结束。Web 仓库列表使用 `meta.nextAfter`，项目列表使用 `data.next`，项目空页返回字符串 `"0"` |
| `ListItems`、`ListNotifications` | 分别用末项 `number` 与末条通知的 `event.id` |
| `ListHistoryMappings`、`ListPlatformTasks` | 历史导入按末项 `seq`，平台任务按末项字符串 `id`，保留原仓库、来源或任务类型 |
| `ListMergeQueue` | 首次省略 `after`，后续传字符串 `next`，空串结束 |
| `ListCommentPage`、`ListReviewPage` | `more=true` 时用 `next` 续读，受 200 条和约 3 MiB 编码预算限制。评论 `latest=true` 要求 `after=0`，仅取最新一页，不能覆盖首屏续页位置 |
| `ListReviewHistory` | 首次 `before=0`，显式传空 `cursor` 开启版本内分段。非空 `next_cursor` 优先，续读该版本时 `before=0`。读完再把 `next` 传给 `before`。省略 optional cursor 保留整版读取 |
| `SearchCode`、`SearchResources`、`SearchSymbols` | 首次省略 `cursor`，后续原样传 `next_cursor`。代码搜索保留偏移量 `after`，不能与非空游标同时使用 |
| `ListEvents` | 初次可用 `latest=true`、`after=0`、空 `epoch`，结果按 ID 升序。后续关闭 latest，传原 epoch 和末条事件 ID。非零位置缺少 epoch 或代次不符返回 `OUT_OF_RANGE`。代次正确且位置超前时返回空页 |

[签名搜索游标](../crates/core/src/search_cursor.rs) 有效期 15 分钟。格式或签名无效、进程换密钥、跨 RPC 使用返回 `INVALID_ARGUMENT`。签名有效但已过期，或同一 RPC 的查询指纹改变，返回 `ABORTED`。两种情况都应重新查询首页。

## 幂等写入与回执

[组织和项目管理](auth.md#组织管理项目管理与用户管理)的五个新增 RPC 要求完整的实例管理员个人令牌，不支持幂等键。提交结果不明时先重新查询。管理这些资料不会赋予调用者看板或仓库的读写权限。

- 新建组织沿用 `CreateOrganization(Org)`，创建者成为所有者。`AdminUpdateOrganization(AdminOrgUpdate)` 的 `expected` 和 `AdminDeleteOrganization(Org)` 的请求都使用变更前的 `Org`（名称、简介、图标种子）。更新可另传新名称和简介，返回 `Org`。删除遵守[组织删除限制](org.md#删除)，成功返回 `Empty`。
- `AdminCreateProject(NewProject)` 必须指定已启用的用户或组织。`AdminUpdateProject(ProjectPatch)` 可修改名称、简介和关闭状态。两者均返回 `Project`。`AdminDeleteProject(AdminProjectDelete)` 另需 `confirm_name` 精确匹配当前的 `owner/name`，成功返回 `Empty`。更新和删除均须在 `project` 中传稳定 ID，并携带当前 `version`。
- 组织资料或项目版本不匹配时返回 `ABORTED`，确认最新状态后再提交。

[仓库管理](auth.md#仓库管理)仅接受完整的实例管理员个人令牌。四个接口均不支持幂等键。写入结果不明时请先重新查询。

- `AdminListRepositories(AdminRepositoryQuery)` 返回跨所有者的仓库摘要。`query` 按 `owner/name` 子串匹配，`owner` 为精确匹配。`state` 为空时包含正常与已归档仓库，传 `active`、`archived` 或 `deleted` 可单独筛选。`can_read` 反映当前调用者的仓库读取权限，管理权限本身不授予代码访问权。
- `AdminCreateRepository(NewRepo)` 须指定已启用的用户或组织。`AdminUpdateRepository(AdminRepositoryPatch)` 可修改 `name`、`description` 和 `public`，归档状态 `archived` 必须单独提交。
- `AdminSetRepositoryDeleted(AdminRepositoryDeletion)` 要求 `confirm_name` 与当前 `owner/name` 完全一致。显式传 `deleted=true` 软删除，传 `deleted=false` 恢复。三项写入均返回 `AdminRepository`。修改已有仓库时，`repo` 使用稳定 ID，`version` 必须匹配当前版本，过期返回 `ABORTED`。

[用户管理](auth.md#组织管理项目管理与用户管理)要求完整的实例管理员个人令牌。`AdminListUsers(Page)` 返回带账号邮箱的 `AdminUsers`。普通 `ListUsers` 和 `Profile` 不返回该邮箱。`AdminCreateUser(AdminCreateUserRequest)` 和 `AdminSetUserRole(AdminUserRole)` 返回 `User`，变更角色时必须显式设置 `admin`。`SetDisabled(User)` 和 `AdminDeleteUser(Login)` 返回 `Empty`。这些操作不支持幂等键，结果未知时先查询用户。请同步升级 Core 和 Web 协议文件。

[资源文件存储](upkeep.md#资源文件存储)只允许完整的实例管理员个人令牌调用。请先用 `GetObjectStorageSettings(Empty)` 读取 `ObjectStorageSettings`。`has_credentials` 表示是否已保存 S3 凭据，响应不含访问密钥 ID 或 Secret。`remote_attachments` 沿用旧语义，仅统计议题和评论附件的 S3 登记。判断 S3 目标是否锁定时要看 `remote_resources`，它还包括发布附件和 Git LFS 对象。

- `enabled=false` 表示本地磁盘。传当前 `revision` 和可选的 `local_path`，目录须为 Core 可读写的绝对路径。路径留空或省略时使用实例默认位置。
- `enabled=true` 表示 S3。指定完整目标，`local_path` 留空。仅同一目标可同时省略 `access_key_id` 和 `secret_access_key` 来沿用凭据。
- `TestObjectStorage(ObjectStoragePatch)` 测试读写，成功返回 `Empty`，不保存配置。`UpdateObjectStorageSettings(ObjectStoragePatch)` 保存前检查目标，成功返回新设置。
- 测试和更新都要传当前 `revision`，过期返回 `ABORTED`。两种操作均不接受幂等键，保存结果未知时请重新读取配置。

先升级 Core，再更新 Web 和使用这些字段的客户端。只支持附件对象存储的旧服务可能忽略 `local_path` 并切回默认目录。旧客户端也不能显示自定义目录和完整登记数。

[测试邮件](auth.md#邮件通知)只允许完整的实例管理员个人令牌调用。请求只含 `recipient`。SMTP 接受后返回 `Empty`，不支持幂等键或回执查询。旧服务返回 `UNIMPLEMENTED` 时需升级 Core。

支持的方法以 [receipts.rs](../crates/core/src/receipts.rs) 为准。传入非空、最多 128 字节的 ASCII metadata `idempotency-key`。普通身份按令牌 ID、方法和键隔离。站点用户按映射 ID、所有者、仓库、角色和排序后的 scopes 确定身份。同一授权的短期令牌换发后可以取回原回执，不同仓库的回执相互隔离。

- 首次成功时，写入和原响应在同一事务中保存。同一身份、方法和键再次提交相同请求返回原响应，不重复产生副作用。请求摘要变化返回 `ABORTED`，包括同键换仓。
- 结果未知时，以原身份调用 `GetOperationReceipt`，`method` 使用 snake_case，例如 `create_repository`。核对 `state=committed`、`repo` 和 `result_type`，按完整消息名解码 `result`。缺少回执时先核对资源状态，不能推定写入失败。
- 查询和重放复核当前凭据、原方法和仓库权限。跨仓 MR 要求源仓可写、上游可读。读者可重放自己解决的讨论，降权后不能再以维护者身份读取他人的讨论处理回执。撤权、令牌过期或账号禁用后不能凭旧键恢复访问。
- 归档、软删除等操作可能改变仓库状态。单仓恢复留下的占位键返回 `ABORTED`，物理清除仓库后不保证回执可用。流式传输不提供自动重放。

## SSE 续读与恢复

先读取 `/api/repos/{owner}/{name}/events/history` 的 `meta.epoch` 与 `meta.nextAfter`。连接同仓的 `events?epoch=...`，把最后确认的十进制 ID 放入 `Last-Event-ID`。只消费已完整解析的 `opengit.event`。事件仅公开 id、repo、actor、action、number 和 created，心跳不推进游标。

| 情况 | 处理 |
| --- | --- |
| 首次连接或断线 | 无游标可从头订阅。正常重连从确认 ID 之后续读。非零 ID 必须带 epoch，格式错误返回 400 |
| 代次变化、游标丢失、过期、超前或跨会话使用 | Web 校验会话、账号、仓库稳定 ID、过滤版本、epoch 和已签发上界。开流前返回 409 和 `resyncRequired=true`，开流后发送 `resync_required`。丢弃旧位置，重新分页取快照 |
| 多个标签或设备 | 每次开流都校验权限与游标。仅当会话、仓库 ID、代次和确认进度都一致时，标签才能共享上游订阅。不同会话独立鉴权，进度不同的读者独立续读。账号、会话和单条订阅均无额外的连接数上限 |
| 并发上限 | 每个 Web 进程默认最多接入 256 条浏览器 SSE 连接，最多建立 64 条上游订阅。上游名额已满时，仍可接入能复用现有订阅的读者，直至浏览器连接达到上限。每个 Core 实例默认独立提供 64 条事件订阅和 96 条文件传输。Web 开流前调用 `GetEventStreamLimits` 获取动态配置，仅在旧 Core 返回 `UNIMPLEMENTED` 时使用 Web 内置默认值 |
| 请求限频 | Core 对每次 `Subscribe` 开流和外部 `ListEvents` 请求执行通用限频。已建立的订阅在每批轮询前等待 500 毫秒，逐批复核凭据和仓库权限，不重复消耗账号与令牌的每分钟请求额度。订阅查询默认最多同时占用 4 个数据库事务名额 |
| 并发已满 | Web 开流前容量不足返回 429、`Retry-After`（配置的秒数，默认 15）和 `X-OpenGit-Stream-Limit: capacity`。只有订阅名额耗尽时 Core 才附加 `x-opengit-stream-limit: capacity`。Web 已开流时将该标记转换为带 `reason=capacity` 和 `retrySeconds` 的 `live_unavailable`，其他限频或故障不附加该原因 |
| 自动补读 | 隐藏标签释放连接，恢复可见后按已确认位置补读。遇到订阅容量限制时前台页面等待配置间隔并随机延迟 0 至 2 秒后补读历史、尝试恢复（默认约 15 至 17 秒），遵守服务端指定的最短等待时间。其他读取故障仍显示重试提示 |
| 慢读 | [有界队列](../web/lib/events.ts) 达到 64 条或 256 KiB 后无法继续入队时，尝试向该读者发送 `resync_required` 并关闭其连接，重新取快照后再订阅。最后一位读者离开时才取消上游 |
| 撤权或过期 | Core 逐批复核授权。Web 的 `access_revoked`、`session_expired` 要求停止旧连接，重新确认权限或登录。主动注销也可能直接关闭流 |

## 回归门禁

1.18.x 只追加字段和方法。已发布字段不得删除、改名、改类型或复用编号。将来主版本移除字段须保留对应 reserved 编号。枚举含义、已有 RPC 的输入输出和流方向、公开导入保持稳定。新增 RPC 同步登记能力、旧端行为和测试。

在仓库根目录运行以下检查。双版本脚本要求本地历史包含基线提交，按基线源码重新生成描述符并与[冻结文件](../crates/proto/opengit-1.17.protoset)比较，再用两代真实程序互访。普通 workspace 测试忽略该独立场景，脚本要求恰好执行 1 项。

```sh
cargo test --workspace --locked
bash tests/protocol-compat.sh
sh packaging/check-postgres.sh
bash sdk/go/generate.sh --check
cargo build --locked --bins
(cd sdk/go && go test -mod=readonly -count=1 ./... && go test -tags=integration -mod=readonly -count=1 ./...)
mdbook build && python3 packaging/check-mdbook.py
(cd web && npm run typecheck && npm run lint && npm run check:i18n)
(cd web && npm run test:integration:p05)
```

[CI](../.github/workflows/ci.yml) 在 Linux AMD64 检查双版本互通，Web 集成任务复用已校验的离线包运行 Go 联调。[SDK 工作流](../.github/workflows/go-sdk.yml) 单独检查生成文件。慢读专项由本地 p05 入口启用。各层实际结果以[验收记录](validation.md)为准。
