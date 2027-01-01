<!--
[INPUT]: opengit.v1 字段、授权实现和真实客户端验证。
[OUTPUT]: 1.18.6 站点凭据、1.18.1 兼容矩阵、匿名读取、Go SDK、最新仓库事件查询、资源文件存储、系统配置与分类传输上限、订阅查询并发与请求限频、幂等响应类型、令牌身份、Fork 直接上游、仓库与提交绑定、提交作者关联、提交历史与父提交差异、账号邮箱与密码、管理员用户与仓库目录、议题候选与标签、仓库 Webhook、仓库导入授权、协议模块、使用语义、队列与在线维护接口与部署限制。
[POS]: 协议消费者的接入说明。协议字段以 proto 为准。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# OpenGit 接口约定

使用 [opengit.v1.OpenGit](../proto/opengit.proto)。Rust 客户端使用 opengit-proto 库中的 `api::open_git_client::OpenGitClient`。Go 项目可使用 [OpenGit Go SDK](../sdk/go/README.md)，模块路径为 `github.com/zhubby/OpenGit/sdk/go`。其他语言使用同一份 proto 生成。服务不需要外部身份系统或 GitHub 账号。1.18.1 的请求标识、错误码、重试、游标、幂等与客户端验证见 [Protocol 契约与兼容矩阵](protocol-matrix.md)。

仅支持 OpenGit 服务名和 opengit:// 适配器。源码构建需保留整个 `proto/` 目录，以 `opengit.proto` 为入口。离线包提供已展开的独立 `opengit.proto` 和 `opengit.protoset`，两者可分别使用。

- `Health`、激活、接受邀请、注册、密码登录（含二次验证）、邮箱验证和密码重置的公开入口允许不带访问令牌。部分只读 RPC 允许匿名读取公开仓库，具体方法见 [Core 的匿名读取清单](../crates/core/src/store.rs)。受保护调用携带 `authorization: Bearer <token>`。名称统一小写。repo 接受 owner/name 或稳定 ID。
- 普通个人令牌默认有效 90 天。MintToken 的 role 为 1 至 5。角色按读取、分流、写入、维护、管理递增。显式授权与团队授权取最高级，再与令牌范围求交。实例管理员不会自动获得私有仓库读取权。受限令牌的 scope 仍与 role、仓库范围、服务标志和当前主体权限同时生效。
- `GetTokenIdentity` 返回当前令牌的 `capabilities`、`token_status` 和 `token_expires`。`token_status` 为 `active` 或 `expired`，普通令牌过期后只允许查询自身身份，`capabilities` 为空，其他 RPC 仍返回未认证。1.18.6 的[站点管理凭据和短期用户凭据](auth.md#codehub-站点用户映射)过期后不可自查。撤销令牌或禁用账号也会直接返回未认证。
- `GetCapabilities` 按实例或指定仓库计算 provider-neutral SCM 能力，返回协议版本、实例指纹、实际仓库 ID、有效 role、scope 和能力名。仓库查询使用 `members.*`、`policy.*`，实例查询使用 `organization.members.*`、`organization.policy.*`。客户端应以返回值决定可用入口，不把 GitLab、GitHub 或 OpenGit 的平台名称当作权限判断。
- `Register`、`Activate` 和 `AcceptInvite` 请求都需要新增字段 `email`。省略邮箱的旧客户端无法创建账号。`PasswordLogin.login` 接受用户名或邮箱。`GetAccountEmail` 和 `UpdateAccountEmail` 仅供本人完整令牌使用，详情见[账号邮箱](auth.md#账号邮箱与-git-提交)。
- `AdminListUsers(Page)` 要求实例管理员的完整个人令牌，返回带账号邮箱的 `AdminUsers`。普通 `ListUsers` 和 `Profile` 沿用原有消息，不包含账号邮箱。
- [仓库管理](auth.md#仓库管理)通过 `AdminListRepositories` 跨所有者读取管理摘要，通过 `AdminCreateRepository`、`AdminUpdateRepository` 和 `AdminSetRepositoryDeleted` 创建仓库、编辑资料、归档、移入回收站或恢复。这些接口均要求实例管理员的完整个人令牌。仓库内容仍按现有权限读取。升级时须同步更新 Core 和 Web 的协议文件。
- 使用 Invite 与 AcceptInvite 创建账号。先 SetMember 加入组织，再用 SetTeamMember 分配团队。团队名称随成员关系建立。SetCollaborator 授权用户或团队，角色 0 撤销。最后一名有效所有者不能退出。
- 仓库和工作项修改传入当前 version。更新只修改提供的 optional 字段。ListRepositories 使用末项 cursor，ListItems 使用末项 number。`ListUsers` 与 `AdminListUsers` 的 `after` 为偏移量。默认 50 条，上限 200 条。
- `Repository` 的 `stars`、`updated` 和 `language` 是只读仓库摘要。`stars` 统计所有已星标账号，`updated` 为最近一次成功推送的 Unix 秒，空仓库回退建仓事件，`language` 按默认分支文件扩展名推断。旧客户端会忽略这些追加字段，受路径读规则限制的仓库返回 `Unknown`。
- `GetRepository` 和 `ListRepositories` 在 [`Repository.upstream_id`](../proto/repository.proto)（字段 22）中返回当前身份可见的直接上游仓库稳定 ID。如果当前仓库并非 Fork，或令牌只能访问该 Fork，字段为空字符串。Web 将此只读字段与目标仓库的 `id` 比较，筛选可写的直接 Fork。创建合并请求时核心仍会校验权限和派生关系。旧版核心不返回该字段，升级时先更新核心，再更新 Web 及其协议文件。
- `CreateRepository`、`CreateIssue`、`CommitFiles`、`CrossMerge` 等写入支持 `idempotency-key`，详见[支持的方法及权限](../crates/core/src/receipts.rs)。同一身份和方法下的键不可跨仓复用。站点用户凭据换发和单仓恢复后的行为见[幂等写入与回执](protocol-matrix.md#幂等写入与回执)。
- [Web 仓库导入](imports.md)依赖 Health 的 `repository_import` 和 `import_empty_guard`。完整个人身份可调用 `AuthorizeRepositoryImport` 和 `RevokeRepositoryImport`。授权仅驻内存，最长 900 秒，不能用于普通管理 RPC。写入须对指定私有空仓原子推送已确认的引用清单，并携带 `opengit.import-empty=<version>`。只读核验可查引用和清单内的 LFS 对象。字段与摘要格式见 [imports.proto](../proto/imports.proto)。
- Git Smart HTTP 使用 Basic，用户名为账号名，密码为访问令牌。令牌范围和角色上限仍生效。仅本机回环允许明文。HTTP 端口提供 Git 原生协议和 [LFS](lfs.md)。
- SSH 使用 git 用户。AddSshKey 传入 title、public_key。只接受 OpenSSH 格式的 Ed25519 公钥。ListSshKeys 查看自己的登记记录。DeleteSshKey 传入记录 id。三个操作均需不限仓库的完整个人令牌。
- 原生 Git 地址的路径使用 owner/name.git。每次 SSH 连接仅解析一次 git-upload-pack 或 git-receive-pack 请求。SSH 不提供终端、文件子系统或端口转发。
- 可选 gRPC Git 远端示例为 `opengit://host:50051/owner/name`。使用本机 helper 和 Git connect。支持 SHA-1 裸仓库。迁入时向空仓库推送本地分支和标签。不要向服务器传入凭证或本地路径作为远端地址。
- ReadCode 的 action 见协议注释。文件和差异最多返回 2 MiB，检查 truncated。需要完整文件时使用 ReadRaw 流，首帧返回当前仓库、解析后的提交、文件大小、SHA-256、文件名和内容类型，后续帧按 64 KiB 发送内容。Raw 默认上限为 256 MiB，调用方可以传入更小的 max_bytes，超过上限时在发送内容前失败。Archive 默认返回 tar 字节流，CodeQuery.format 设为 `zip` 时返回无压缩 ZIP 字节流。CommitFile 更新或删除文件时提供当前分支提交号 expected。ChangeRef 使用完整引用名和预期旧值。
- [议题指派与标签](relations.md)使用 `ListIssueAssignees` 分页查询有仓库读取权限的账号。`PutLabel` 支持可选的 `expected_exists` 存在性检查。议题描述继续使用 Markdown 文本字段 `body`。
- Issue 与 MR 共用仓库内编号。ListItems 用 kind 区分 issue 和 mr。MR 支持同仓分支和跨 Fork 快照。Web 的 MR 描述通过现有 `body` 字段传递 Markdown。评论 number 为 0 时须指定提交。评审绑定源提交。解决行内讨论时传入原评论 ID 和 resolve。DeleteComment 按仓库和评论 ID 删除，作者可删除自己的评论，维护者及 owner 可删除仓库内任意评论，传入非零 number 时还会校验评论所属工作项。
- SetRules 配置默认分支保护。审批、检查与未解决线程要求会自动启用必须经过 MR。外部 CI 使用服务令牌 Subscribe 订阅 push，以 ReportCheck 上报提交结果。检查名称采用 `令牌ID/检查名`。run 递增，旧结果不能覆盖新批次。合并时同时传入 MergeStatus 返回的 head 和 base。squash 可选择压缩合并。
- Web 创建发布时由目标标签或标题确定 `Release.tag`，发布说明以 Markdown 写入 `Release.body`。使用 `CreateRelease` 时仍需传入标签名。带附件的发布先建草稿，Upload 首帧只发附件元数据和声明长度。后续帧最多 64 KiB。SHA-256 可由客户端声明并校验。UpdateRelease 发布时填写完整版本信息。已发布附件不可覆盖。GetRelease 省略 tag 取最新稳定版。删除发布保留 Git 标签。
- `ListEvents` 默认按事件 ID 升序翻页。首次查询可设 `latest=true`、`after=0` 并留空 `epoch`，读取当前可见仓库的最新 `limit` 条，页内仍按 ID 升序返回。继续读取时关闭 `latest`，传入末条 ID 和本页的 `epoch`。`Subscribe`、`Audit` 和带游标的查询均不接受 `latest=true`。旧核心会忽略新字段并返回最早一页，使用新版个人主页前应先升级核心。
- `Subscribe` 断流后带最后确认的事件 ID 和 `epoch` 续读。代次改变后重新读取快照。每个 Core 实例默认最多接入 64 条订阅，订阅查询默认占用至多 4 个业务事务名额。文件传输独立计数，默认总上限为 96。各类别满足分类和总量上限时放行，等待超时或队列满时返回 `RESOURCE_EXHAUSTED`，LFS 繁忙使用 `UNAVAILABLE`。
- `GetSystemSettings` 和 `UpdateSystemSettings` 需要实例管理员的完整个人凭据。更新时提交当前 `revision` 和全部运行参数。旧客户端省略维护周期、引用保留天数或最低可用空间时，服务端保留现值。版本不符返回 `ABORTED`，非法值返回 `INVALID_ARGUMENT`。成功返回新版本，响应丢失后请先回读。字段和生效范围见[系统配置与限流](upkeep.md#系统配置与限流)。
- `GetObjectStorageSettings`、`TestObjectStorage` 和 `UpdateObjectStorageSettings` 仅供实例管理员使用。详见[请求与凭据规则](protocol-matrix.md#幂等写入与回执)。切换[资源文件存储](upkeep.md#资源文件存储)后，议题附件、发布附件和 Git LFS 继续通过各自的原有接口上传和下载。
- `GetEventStreamLimits` 需要登录并具备事件读取权限，仅返回 `web_subscriptions`、`web_readers` 和 `retry_seconds`。仓库权限仍由仓库查询和订阅分别验证。
- 普通请求限频覆盖开流、重连和外部历史查询。已建立的订阅逐批复核身份、令牌范围和仓库读取权限，内部复核不再重复计入账号和令牌的请求次数。区分订阅满额和普通请求限频的方法见[续读与恢复](protocol-matrix.md#sse-续读与恢复)。
- 仅仓库管理员可以调用 `Export`，按 JSON Lines 导出协作数据。代码和附件分别通过 Git 和 Download 迁出。

## 提交历史与差异

`ReadCode` 的 `log` 和 `commit` 在 `CodeData.author_logins` 中按完整提交 SHA 返回匹配的作者账号。未匹配时省略相应键，历史文本和详情 JSON 保留原始署名。版本比较和发布说明的提交条目使用 `VersionCommit.author_login`。这些字段不包含账号邮箱。客户端按返回的登录名生成[个人资料短地址](web-routes.md)，不得根据 Git 姓名猜测账号。

`ReadCode` 的 `log` 操作按 `revision` 读取历史。可选 `path` 按文件或目录筛选相对首父提交的内容或模式变化，再应用 `skip` 和 `limit`。每行按制表符分隔完整提交 SHA、作者、作者时间的 Unix 秒数和提交摘要。只消费以换行符结束的完整记录。

`commit` 要求 `revision` 为当前仓库可达的完整提交 SHA。`data` 是 UTF-8 JSON，包含 `oid`、按 Git 顺序排列的 `parents` 数组、`author`、`created`（Unix 秒数字符串）、`summary` 与 `message`。不接受路径或基线。元数据超过 2 MiB 时请求失败。

`commit-diff` 使用相同的提交标识，返回统一补丁。默认相对第一个父提交生成，首次提交相对空树。可传 `base` 切换到其他直接父提交，或传 `path` 按字面路径限定范围。补丁上限为 2 MiB，`truncated` 为真时最后一个文件可能不完整。空补丁表示树内容没有变化。读取受[路径级代码权限](policy.md#路径级代码权限)约束。

## 1.7.0 接口扩展

集成客户端可先检查 `HealthInfo.instance_fingerprint`，再使用 `GetTokenIdentity` 和 `GetCapabilities` 校验当前令牌身份、scope 与实例或仓库能力，见[认证说明](auth.md#实例绑定与能力协商)。这两个接口只描述当前调用者，不能用来枚举其他账号或绕过仓库授权。`ReadCode` 的 `resolve` 操作仅解析可达提交，结果中 `data` 为空。所有 `ReadCode` 响应通过 `repository_id` 和 `owner` 标明当前仓库授权归属。依赖此绑定的客户端应拒绝缺少这些字段的旧服务。

支持幂等键的写入会把完整响应保存为 `OperationReceipt.result`。`OperationReceipt.result_type` 给出对应的完整 protobuf 消息名，例如 `opengit.v1.Repository`、`opengit.v1.Item` 或 `opengit.v1.Empty`。`Comment` 与 `ResolveDiscussion` 返回 `opengit.v1.Discussion`，`Unapprove` 返回 `opengit.v1.Empty`。`SetAssignees`、`PutLabel` 与 `PutMilestone` 分别返回 `opengit.v1.Item`、`opengit.v1.Label` 与 `opengit.v1.Milestone`。客户端应按 `result_type` 选择解码器，并在同一令牌、方法和键下复用原请求。请求内容变化会返回冲突，令牌撤销、过期或仓库权限变化后不能依赖旧回执恢复写入权限。

组织成员、团队和组织通知使用 `members:read`、`members:write`，团队继承和组织默认角色使用 `policy:read`、`policy:write`。这些是实例级个人权限，只接受未限定仓库、非服务、角色足够的个人令牌。写入要求 role 5，读取要求 role 至少 1，并且仍需通过组织所有者或成员关系检查。仓库范围令牌只声明仓库级 `members.*` 和 `policy.*`，不会声明组织级能力。`audit:read` 只对实例管理员的非服务令牌生效，仓库管理员、服务令牌和受限仓库令牌不能读取实例审计。

仓库管理员使用完整个人凭证调用 `ListWebhooks`、`CreateWebhook`、`UpdateWebhook` 和 `DeleteWebhook`。更新时传入完整配置和当前 `id`、`version`，密钥留空保留旧值。删除同样要求当前版本。空 `events` 表示全部事件，响应仅返回订阅信息和最近 20 条投递，`needs_secret` 表示恢复后须重新设置密钥。见[协议](../proto/webhooks.proto)与[配置指南](webhooks.md)。已有 `og webhook` 客户端不依赖这四个方法。

新增 `PasswordLogin`、`Register` 和 `ChangePassword`，权限及初始管理员见[认证说明](auth.md)。新增 `ListMergeQueue` 和 `RetryMerge`，用法及权限见[合并队列](queue.md)。仓库管理员可通过 `SetPathRule` 和 `ListPathRules` 配置路径级读写 allow/deny 规则，显式 deny 优先，同一规则主体的 allow 会形成路径白名单。含路径规则的仓库暂不提供完整 Git fetch 和归档，以避免通过对象包或 tar 绕过路径过滤。`Monitoring` 在字段 21 和 22 追加 `started_unix_nano` 与 `sampled_unix_nano`。1.7.0 版 og 可从旧服务导出 Prometheus 文本，推送 OTLP 需要新版时间字段。详见[指标导出](metrics.md)。旧字段和方法保留，1.7.0 数据库格式为 20，1.6.1 的格式 11 会自动升级。

## 1.6.1 兼容性

1.6.1 数据库沿用格式 11。ListReviewHistory 未提供 cursor 时沿用整版查询。显式传空字符串启用版本内续读，有 next_cursor 时用它继续当前版本，读完再用 next 作为 before。旧服务忽略新增字段，读取超大版本需要配套升级。

新增 PrepareServiceTokenRotation 和 RotateServiceToken。轮换服务令牌需升级服务和 og，旧客户端单独发放和撤销凭据不会切换必需检查。轮换后由新凭据重新上报检查。

## 1.6.0 接口扩展

新增 `CreateBackup`、`RunMaintenance`、`GetMonitoring`，均要求完整的实例管理员个人令牌。[备份](operations.md#在线备份)和[维护](upkeep.md)不支持请求幂等键。单仓恢复保留已用键并拒绝重放，见[操作指南](restore-repo.md)。评审消息移至源码的 `reviews.proto`，仍使用原有包名、消息名与字段号。数据库格式保持 11。

## 1.5.0 接口扩展

新增 `RefreshCrossMerge` 和 `ListReviewHistory`。前者要求原作者同时具备原 Fork 写入与上游读取权限，核对原评审版本与要发布的源分支提交。后者按快照倒序分页，见[评审历史](reviews.md)。`MergeStatus` 返回的 `Eligibility` 新增 CODEOWNERS 审批进度和无效规则提示。数据库格式保持 11。

## 1.4.0 接口扩展

新增 `GetRefPolicy` 与 `RotateDeployKey`，见[仓库保护](policy.md)。客户端[镜像和批量导出](mirrors.md)使用现有 Git 和导出接口。[Webhook](webhooks.md) 沿用事件流和分页接口。无过滤任务可继续使用原状态文件，修改过滤条件需另选状态文件。

## 1.3.0 接口扩展

- [项目和迭代](projects.md)与[个人保存查询](discovery.md#保存和重跑查询)要求完整个人令牌。服务账号、限定仓库、限定操作或角色上限低于 5 的令牌均不能访问。普通 SearchCode 仍支持带有 code:read 权限的受限令牌。
- 项目、迭代和查询定义分别维护版本。更新必须使用各自的当前版本，冲突返回 Aborted。新字段和方法已加入 opengit.v1，旧客户端可继续使用原有接口。

- [讨论区](forum.md)沿用 `issues:read` 和 `issues:write`。[Wiki](wiki.md)沿用 `code:read` 和 `code:write`。
- [历史导入](history.md)和映射查询仅允许仓库管理员使用完整个人令牌。导入的 MR 按历史记录保存，不能用本地分支执行合并。仓库导出包含讨论和 Wiki 历史，完整个人令牌还可导出来源映射。

## Git 协议范围

CommitFile 新建普通文件时使用 100644。修改已有文件时保留执行位和符号链接类型。编辑符号链接只更新目标文本。该接口拒绝用文件覆盖目录或子模块。

- 三种入口均支持 Git v0 和 v2 拉取，仓库使用 SHA-1。支持普通克隆、拉取、推送、分支、轻量和附注标签、按深度浅克隆与补全历史。公告分支、标签、Notes 与 HEAD。v2 支持未初始化分支和 blob:none、blob:limit 过滤。
- 支持多引用推送。全部引用先过策略校验。支持 atomic 和 push-options。客户端收到失败后用 `git ls-remote` 核对服务端状态。暂不支持 SHA-256 仓库。
- 从 1.3.0 开始，`og repo import` 与 `og repo import-batch` 会先检查 `HealthInfo.import_empty_guard`。1.2.0 服务端只记录推送选项，客户端会在建仓前提示升级。首次导入和重试均发送 `opengit.import-empty=<仓库版本>`。服务端在写入引用的事务中核对仓库版本，目标须为未归档、无待处理转移的私有空仓库。
- 推送最多 4096 条引用、100 万个包内对象。单个对象和差量重建结果上限 256 MiB。包长度受仓库配额限制。展开数据累计预算为配额的 16 倍。单次 Git 会话最长 900 秒。
- 服务使用 libgit2 生成差异、行归属与合并结果。文本格式和冲突判定与其他 Git 实现存在差异。归档按原始树输出 tar 或 ZIP，不执行外部过滤器或归档替换。ZIP 使用存储模式，调用方应以响应格式而不是压缩算法判断内容。

## 范围和限制

1. 单实例，仅支持 Unix。SQLite 串行写入，PostgreSQL 支持部分[按仓并发写入](concurrency.md)。服务托管代码，外部 CI 执行任务。Core 提供 gRPC 管理接口，独立的 [Web 应用](../web/README.md) 通过固定 BFF 路由访问 Core。
2. 部分集合一次返回整组结果。大型讨论、版本集合和检索仍受 gRPC 消息大小限制。跨仓源码搜索按提交树和内存过滤索引查找候选文件，按字面文本匹配。全文索引覆盖工作项标题和正文。
3. 恢复需要停服。1.7 在线备份在冻结与发布时占用全局写事务。推送提交阶段和合并占用数据库写事务，重负载需关注等待。引用异常时先保留数据，排查 pending，不能直接删日志。原始快照和数据卷需由部署方保护。可另用[加密归档](archive.md)保存副本。
4. 新实例只在空数据目录中创建表。后续启动、维护与恢复执行[顺序迁移](database.md)。
