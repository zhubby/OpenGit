<!--
[INPUT]: OpenGit 当前账号、邮件、会话和密码认证能力，1.15 至 1.17 版本目标。
[OUTPUT]: 三个版本的详细实施范围、数据契约、验收、发布和回滚计划。
[POS]: 产品版本实施计划，后续代码、测试、文档和部署以此为边界。
[PROTOCOL]: Update this header, then check AGENTS.md
-->

# OpenGit 1.15 至 1.17 版本实施计划

## 当前推进状态

- 计划文档已建立，1.15、1.16 和 1.17 的目标均已落地，1.17 的 PostgreSQL Web 端到端和生产 HTTPS 登录仍保留为未验证边界。
- 1.15 已落地格式 30 的注册策略、格式 31 的本地 TOTP、格式 32 的账号邮箱动作迁移，包含公开注册门禁、待验证账号、邮箱验证/重发、密码找回、令牌撤销、TOTP 设置/确认/禁用、恢复码、两步登录挑战、独立密钥和 Web BFF/页面。
- 1.15 Core、完整 journeys、Web typecheck/lint/build、本地 SMTP 回环和真实浏览器流程已通过。`packaging/check-postgres.sh` 的 PostgreSQL/SQLite 迁移、恢复、账号邮箱和密码回归 100 项已通过。注册策略、账号动作和 TOTP 在 PostgreSQL 上仍未单独执行端到端操作，因此本版本仍保留该验证边界。
- 便携快照不携带 TOTP 表，恢复时清理挑战、恢复码和 TOTP 方法。恢复后的账号需要重新启用 2FA，因为 `totp.key` 是实例卷内密钥，不进入便携快照。

## 总体边界

- 1.15 账号与安全，包含初始化、注册策略、邮箱验证、密码找回和 2FA。
- 1.16 代码与协作体验，包含在线编辑、文件上传、Issue 附件和匿名访问。
- 1.17 轻量自托管，包含完整 Compose、升级和恢复体验。

1.17 当前实现包含默认 Core + Web Compose、SQLite 默认路径、PostgreSQL 覆盖、Core/Web health 与 ready、独立 Web 会话卷、外置备份覆盖、幂等迁移、整库恢复到新目录和损坏快照拒绝。范围不含安装向导，也不恢复已下线的 snippets 运行时功能。

Logto 不放入 1.15 必交范围。后续可作为 OIDC 身份源接入，但不能代替 OpenGit 的仓库授权、Git Token、SSH、公钥、服务账号和审计。

三个版本共同遵守以下规则。

- Core 是认证和授权最终执行点，Web 不能只隐藏按钮。
- 现有个人 Token、服务 Token、SSH、og、gRPC 和恢复命令保持兼容。
- 新迁移只追加，SQLite 与 PostgreSQL 语义一致。
- 账号、Token、邮件、Session 和恢复操作需要回读证据。
- 备份、回滚和恢复验证先于部署结论。
- 不将 fixture、CI 绿灯或本地构建当作真实功能验收。

# 1.15 账号与安全

## 目标与边界

1.15 只交付本地账号安全闭环。

1. 安全初始化
2. 注册策略
3. 账号邮箱验证
4. 密码找回
5. 本地 TOTP 2FA
6. 旧账号、旧 Token、SSH、og 和恢复兼容
7. 安全审计
8. SQLite、PostgreSQL、备份、恢复和回滚验收

明确不做 OIDC、SAML、LDAP、SCIM、第三方登录、Logto 组织同步、Passkey、WebAuthn、组织权限重构和 REST API。

## 数据迁移

当前基线格式为 29。本轮已追加格式 30、31 和 32，分别承载注册策略、本地 TOTP 以及账号邮件动作。

新增内容如下。

- registration_settings，保存 closed、invite_only、verified_email、open 和版本信息。
- account_emails.verified 保存账号邮箱所有权状态，通知邮箱的 verified 字段不复用。
- account_email_actions 和 account_email_deliveries 保存账号邮箱验证和密码重置的摘要、卷内密文、用途、有效期、尝试次数、消费时间和独立队列。
- two_factor_methods，保存 TOTP 密钥密文、启用状态、时间和版本。
- two_factor_recovery_codes，保存恢复码摘要、生成时间和消费时间。
- two_factor_challenges，保存登录挑战摘要、用途、有效期、尝试次数和消费时间。

所有 Secret 只保存摘要或使用现有实例密钥密封。便携快照不包含 TOTP 表或明文 Secret。迁移失败整批回滚，旧版本二进制拒绝打开格式 30，回滚使用完整备份而不是降级迁移。

## 安全初始化

新实例取消正式运行路径上的固定默认管理员密码。

- 生成一次性 bootstrap Secret，只通过受控文件或标准输入传递。
- 服务端只保存摘要，15 分钟有效，使用一次即失效。
- 首次设置管理员用户名、密码和账号邮箱。
- 首次管理员完成账号邮箱验证后，才允许远程管理。
- 首次管理员完成密码设置后才可启用 2FA。

既有实例保留已有密码、Token、SSH、公钥和组织权限。升级不自动重置账号。仍存在公开默认密码时显示高优先级提示。备份恢复不得重新创建或重置管理员。

## 注册策略

四种模式如下。

- closed，禁止公开注册。
- invite_only，只允许管理员邀请。
- verified_email，注册后必须验证账号邮箱。
- open，允许注册，但仍执行唯一性、限频和邮箱格式检查。

Core、Web、gRPC 和 CLI 使用同一策略。新实例默认 invite_only，既有实例迁移后保持当前行为。注册失败不消耗邀请，禁用账号不能通过重新注册绕过。

## 邮箱验证

1. 注册成功后创建账号邮箱验证 Token。
2. 发送一次性令牌邮件。
3. 验证前只显示待验证状态，不建立完整权限 Session。
4. 成功后写入账号邮箱 verified 状态并建立完整 Session。
5. 重发使旧 Token 失效。
6. Token 十分钟过期，重发动作按账号限频，连续失败由独立限频器阻断。

placeholder 邮箱不能视为已验证，账号邮箱继续与通知邮箱分离。

## 密码找回

1. 用户提交用户名或账号邮箱。
2. 账号存在与否返回相同响应。
3. 只有已验证账号邮箱可以接收重置邮件。
4. Token 十分钟有效且只能使用一次。
5. 重置前再次检查账号未禁用。
6. 成功后撤销个人 Token、Web Session 和活动事件流。
7. SSH 公钥、Deploy Key、仓库授权和组织成员关系保留。
8. BFF 不回显账号是否存在，Core 保留统一认证限频和令牌撤销边界。

邮件正文不包含仓库、代码、Token 或密码。

## 2FA

1.15 实现本地 TOTP，不实现 WebAuthn 和 Passkey。

启用流程如下。

- 账户安全页要求重新验证当前密码。
- 生成 160-bit 随机 Secret。
- 返回 otpauth URI 和手工 Secret。二维码作为后续 UI 优化，不阻塞 1.15。
- 用户提交当前 TOTP 成功后才写入启用状态。
- 生成十个一次性恢复码，只展示一次。
- Secret 使用新增 Totp 实例密钥密封。

登录流程如下。

1. 用户提交用户名和密码。
2. 密码正确且启用 2FA 时不签发个人 Token。
3. 返回短期、单次、绑定浏览器的 challenge。
4. 用户提交 TOTP 或恢复码。
5. 成功后签发现有个人 Token 并建立 Web Session。
6. 允许当前时间窗前后各一个 30 秒窗口。
7. 同一 challenge、同一验证码和同一恢复码不可重复使用。
8. 失败次数和限频独立于密码登录。

关闭 2FA 需要当前密码和一次 TOTP 或恢复码。恢复码只保存摘要，使用后立即标记。管理员不能读取恢复码。

## 协议和 BFF

在 identity.proto 追加 RegistrationPolicy、邮箱验证、密码找回、TwoFactorSetup、TwoFactorChallenge 和登录两步流程消息与 RPC。

旧 PasswordLogin 保持兼容。启用 2FA 的账号通过新两步接口完成登录，旧客户端收到明确的前置条件错误。客户端不能提交 verified、secret_hash 或 enabled 状态。

Web 新增注册策略、邮箱验证、密码找回和 2FA 的 BFF 路由，沿用 CSRF、同源、严格 JSON、HttpOnly Session 和现有撤销机制。

## 1.15 依赖和实施顺序

1. 追加格式 30 迁移和快照字段。
2. 增加注册策略 Core RPC，并对 Register 和 AcceptInvite 强制执行。
3. 增加账号邮箱验证和邮件 Token。
4. 增加密码找回。
5. 增加 TOTP、恢复码和登录 challenge。
6. 生成协议绑定。
7. 接 Web BFF 和页面。
8. 运行 Core、Web、SQLite、PostgreSQL 和真实 SMTP 验收。
9. 更新认证、数据库、部署和验收文档。

## 1.15 验收

- bootstrap 一次性使用、过期、重放和重启
- 四种注册策略
- 邀请成功、失败和不消耗邀请
- 账号邮箱验证成功、过期、重复、重发和限频
- placeholder 邮箱不能通过验证
- 忘记密码存在和不存在响应一致
- 重置 Token 过期、重放、限频和撤销
- TOTP 设置、错误码、时间窗、重放和禁用
- 恢复码单次使用和全部耗尽
- 2FA 登录、失败、challenge 过期和账号禁用
- 旧密码、Token、SSH 和 og 继续可用
- SQLite、PostgreSQL、备份和恢复
- 真实浏览器中英文、320px、390px 和桌面流程
- 敏感值不进入日志、URL、审计 detail 或浏览器响应

# 1.16 代码与协作体验

## 目标

将已有代码写入能力和附件协议接入 Web，允许公开仓库匿名只读。

必须交付文件新建、编辑、重命名、删除、上传、当前分支或新分支提交、新分支直接创建 MR、expected revision 冲突提示、Issue 和评论附件全流程、公开仓库匿名浏览以及 Raw、归档和 Release 下载。

不做 CI Runner、OCI Registry、Pages、在线 IDE 或社区推荐。

## 文件编辑

复用现有 CommitFile、CommitFiles 和 ApplyCommit RPC。代码页增加编辑、删除、新建和上传入口。保存前显示 Diff，写入携带 expected revision，服务端继续执行路径规则、分支保护和 CODEOWNERS。

上传先进入 BFF 临时目录，限制单文件、总请求、文件名和 MIME。确认提交后才写入 Git，未绑定临时文件按 TTL 清理。

## Issue 附件

附件使用不可猜测 ID，记录大小、摘要、类型、原始文件名和资源归属。资源或评论提交时原子绑定，未绑定对象按 TTL 清理。下载每次重新检查工作项和仓库权限，直链不能绕过会话。

## 匿名访问

匿名允许公开仓库列表、详情、代码、Raw、归档、Release 和附件。匿名禁止 Issue、评论、MR 写入、私有搜索、组织成员、管理员和私有资料。

Web 根布局按路由区分公开读取和必须登录页面，Core 继续按可见性和路径规则授权。

## 1.16 验收

- 文件新建、编辑、删除、重命名和上传
- 新分支提交并发起 MR
- 并发编辑冲突
- 分支保护拒绝
- Issue 和评论附件全流程
- 私有附件不可匿名读取
- 公开仓库匿名代码、Raw、归档、Release 下载
- 匿名不能读取私有资源和协作写入口
- Git、Token、SSH、权限和撤权回归
- 三种视口和中英文回归

## 依赖顺序

1. 依赖 1.15 Session、CSRF 和审计稳定。
2. 先完成文件写入 UI，再完成附件。
3. 附件权限回归通过后开放匿名只读路由。
4. 匿名上线前对所有 API 和页面做私有仓库回归。

# 1.17 轻量自托管

## 目标

让个人开发者和小团队用一套 Compose 配置完成启动、升级、备份和恢复，不需要额外安装向导。

必须交付完整 Compose、SQLite 默认运行路径、PostgreSQL 可选覆盖、配置 health 和 ready 检查、升级前备份、恢复预演、校验、失败保护和密钥卷回滚文档。

不做多节点高可用、自动云数据库、自动证书购买、无确认破坏性恢复和跨实例实时复制。

## Compose

默认 docker compose up -d 启动 Core 和 Web，并提供 PostgreSQL profile、健康检查、就绪检查、依赖顺序、Core 数据卷、Web Session 卷、可选备份卷、非 root、只读根文件系统、最小 capabilities 和 Secret 文件注入。

开发默认 SQLite，生产明确要求 HTTPS 和一致信任根。

## 升级

升级使用 Compose 停写和命令行维护命令完成，不提供安装向导。

1. 进入维护模式并拒绝新写入。
2. 等待 Git 写入和平台任务安全停止。
3. 生成备份并执行 `opengit verify`。
4. 使用新版本执行 `opengit migrate`。
5. 重启 Core 和 Web。
6. 回读 health、ready、版本和 schema。
7. 运行最小登录、Git 和仓库读取检查。
8. 失败时保留原卷并使用备份恢复。

## 恢复

恢复分预演和实际执行。预演只读检查摘要、schema、卷身份、Git 对象和附件清单。实际恢复必须有明确确认并先生成当前状态保护备份。恢复后执行 verify，未通过前不开放写入。单仓恢复与整库恢复使用不同入口和报告。

## 1.17 验收

- 空目录 SQLite 一键启动
- Core 和 Web 同时 Ready
- 重启后配置和账号保留
- PostgreSQL profile 连接和失败诊断
- 1.15 账号、邮箱、2FA、Token 和 Git 回归
- 备份中断后原实例继续可用
- 恢复预演不修改目标
- 损坏快照被拒绝
- Git 对象缺失时拒绝开放写入
- 恢复后账号、仓库、LFS、附件、通知和权限回读
- 低资源环境记录启动时间、内存和 Git 操作延迟

## 依赖顺序

1. 依赖 1.15 认证和迁移契约。
2. 依赖 1.16 附件、公开路由和维护任务稳定。
3. 先完成 Compose 和探针，再完成升级和恢复。
4. 最后做低资源和中断恢复演练。

# 跨版本完成门槛

每个版本完成前必须有代码和协议测试、SQLite/PostgreSQL 测试、真实 Web 路径、权限回归、部署或恢复回读、同步文档和未验证项说明。

版本之间不提前共享未稳定协议。1.15 先稳定账号安全，1.16 再扩大代码和公开读取边界，1.17 最后产品化部署和恢复。
