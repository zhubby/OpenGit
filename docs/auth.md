<!--
[INPUT]: 账号邮箱、密码、SSH 密钥与实例管理 gRPC、Web BFF、初始账号和既有 Token 登录。
[OUTPUT]: 1.18.6 站点协议接入、站点凭据期限、工号与邮箱自动映射、令牌身份自查、实例指纹、登录、随机头像、语言菜单、账户安全、注册策略、邮箱验证与补发、密码找回、TOTP 与挑战失效、系统邮箱设置弹窗与测试、通知邮箱、导入站内通知与组织通知入口、登录用户文档、保持登录与撤销、注册、改密弹窗、个人 SSH 公钥、个人访问令牌管理、个人第三方凭证与实例协议、一次性初始化、个人资料短地址、公开仓库展示与导航、Admin 导航、运维、资源文件存储、部署配置与系统限额、管理目录分页、跨所有者仓库管理、组织与项目管理、用户邮箱与生命周期、角色与权限保护。
[POS]: 身份认证说明，不改变 Git 的 Token 与 SSH 认证方式。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 登录与注册

在 `/register` 填写用户名、账号邮箱和密码。在 `/login` 的密码登录页可以输入用户名或账号邮箱，两者使用同一密码。个人 Token 登录继续可用。Git HTTPS 使用个人 Token，SSH 使用登记公钥。实例管理员可在注册策略中选择关闭公开注册、仅允许邀请、注册后验证邮箱或直接开放注册。

### 账号邮箱验证与密码找回

启用 `verified_email` 策略或 `require_email_verify` 后，公开注册会创建待验证账号并发送一次性邮箱令牌。验证前不建立完整权限会话，令牌有效期为 10 分钟，重发会使旧令牌失效。验证邮件未收到或令牌已过期时，若仍允许公开注册且需要邮箱验证，可从验证页返回注册页，重新提交原用户名、原邮箱和原密码。系统只向匹配的待验证账号补发，不会修改密码或建立会话。已登录用户也可在账户安全页重发。占位邮箱不能接收验证邮件，未验证邮箱不能接收密码重置邮件。

登录页的「忘记密码」只接受账号邮箱。无论邮箱是否存在、未验证、占位或账号已停用，Web 都返回相同的成功投影，避免账号枚举。已验证账号收到 10 分钟、单次使用的重置令牌。成功重置后会撤销该账号的个人 Token、Web 会话和活动事件流，SSH 公钥、仓库授权和组织成员关系保留。邮件正文不包含仓库、代码、Token 或密码。

### 本地 TOTP 两步验证

在 `/account/security` 使用当前密码开始设置，使用验证器确认服务端提供的 `otpauth` URI 或手工密钥后启用 TOTP。恢复码只展示一次并以摘要保存。密码登录在密码正确后先返回短期一次性 challenge，再要求 6 位 TOTP 或未使用的恢复码。challenge 只存于当前浏览器的 `sessionStorage`，不会放入 URL。激活用过的时间步不能再次登录。改密、找回密码、停用账号和关闭两步验证均会作废尚未完成的登录挑战。停用后重新启用也不能恢复旧挑战。禁用两步验证需要当前密码和一次 TOTP 或恢复码。便携恢复不携带 TOTP，恢复后的账号需要重新设置。

## 账号邮箱与 Git 提交

在「个人设置 → 个人资料 → 账号邮箱」查看或更换邮箱，也可以使用 [og](cli.md) 的 `og auth email` 和 `og auth email --set alice@example.com`。运行 `git config user.email` 查看本地仓库当前配置，运行 `git log -1 --format=%ae` 查看最近一次提交的作者邮箱。使用同一邮箱即可关联已有提交，无需改写历史或重新推送。

每个个人账号使用一个全站唯一邮箱。保存时去掉首尾空格并转成小写。地址须为 ASCII，最多 254 字节，本地部分最多 64 字节，域名至少两段。保留 `.invalid` 后缀。加号别名和点号均保留。更换成功后，密码登录和提交关联改用新地址，旧地址解除关联。本人可查看和修改账号邮箱。实例管理员也可在[用户管理](#组织管理项目管理与用户管理)列表查看账号邮箱。公开资料和普通成员列表不显示该地址。账号邮箱独立于[邮件通知](#邮件通知)的收件地址与验证状态。

升级到格式 29 时，每个既有个人账号会获得一个随机的 `@users.invalid` 占位邮箱，自动初始化的管理员也使用占位邮箱。占位地址可配合已有密码登录，不用于匹配 Git 提交或发送邮件。只有 Token 的账号仍用 Token 登录。

提交列表、详情和主页贡献统计读取 Git 作者邮箱，忽略大小写和首尾空格。作者名相同或提交者邮箱相同都不足以建立关联。未匹配或账号停用时只展示 Git 署名。平台生成的提交沿用 `用户名@opengit.invalid` 隐私地址，系统地址 `git@opengit.invalid` 不映射个人。提交关联仅按当前账号邮箱匹配，不要求验证邮箱所有权。提交关联用于展示和统计，不能证明作者身份，也不会授予权限。

## 个人 SSH 密钥

以完整个人身份登录，在「个人设置 → SSH 密钥」打开 `/account/ssh-keys`。选择「新建 SSH 密钥」，填写便于识别设备的名称，粘贴 `~/.ssh/id_ed25519.pub` 中以 `ssh-ed25519` 开头的单行 OpenSSH 公钥。名称最多 128 个 UTF-8 字节，公钥最多 4096 个字节。私钥文件 `~/.ssh/id_ed25519` 应始终留在设备上，切勿上传或粘贴。

添加后可用 `ssh-keygen -lf ~/.ssh/id_ed25519.pub` 核对 SHA256 指纹。列表还会显示创建时间、最近使用时间和有效状态。新密钥默认长期有效，可单独设置未来的 UTC 到期时间，清空后保存即可恢复长期有效。到期或确认删除后，后续 SSH 认证不再接受这把密钥。设备遗失时应及时删除对应密钥。

个人密钥按本人现有仓库权限访问。单仓自动化使用独立的部署密钥，详见[权限与保护策略](policy.md)和 [og 指南](cli.md)。

## 个人访问令牌

在「个人设置 → 访问令牌」打开 `/account/tokens`，点击「创建令牌」。在弹窗中填写便于识别用途的名称，选择 7、30、90 或 365 天，也可以按秒自定义，范围为 1 到 31536000 秒。表单预选 30 天。创建的个人令牌可登录 Web 或用于 Git HTTPS，访问权限随本人权限变化。请仅在可信设备上使用。

创建成功后立即复制并妥善保管令牌。关闭弹窗后，列表仅显示名称、类型、ID、访问范围和时间等摘要。如未保存明文，先撤销该令牌，再创建新的令牌。若提交后连接中断，请先刷新列表核对结果，以免重复创建。

列表也可能包含登录时签发的令牌和服务令牌。撤销前请在确认弹窗核对名称与 ID。使用该令牌的会话和应用会在下一次鉴权时失去访问权限。

## 第三方代码托管凭证

从「个人设置 → 第三方凭证管理」进入 `/account/credentials`。以完整个人身份登录后，可添加或删除本人的来源 Token。先填写凭证名称，再选择 GitHub.com、GitLab.com、自建 GitLab 或 GitHub Enterprise Server（GHES）。自建平台需填写实例根地址，最后填写访问令牌。自建 GitLab 可直接使用 HTTP 或 HTTPS。HTTP 会明文传输令牌，请仅在可信网络中使用。其他平台要求 HTTPS。Web 仓库导入只引用与来源类型和实例匹配的凭证 ID。令牌加密保存，不能回显，删除本地凭证不会撤销来源平台上的令牌。权限和密钥备份见[导入指南](imports.md#准备来源凭证)。

## 初始管理员

应用首次启动新认证模块时，创建 `opengit` 用户，初始密码为 `opengit`，具有实例 admin 权限。SQLite 和 PostgreSQL 行为相同。实例管理员不会自动取得其他用户私有仓库的读取权限。

初始化标记与密码摘要在事务中一起持久化。重启、改密、禁用、删除和整库恢复都不会重设默认密码或重新创建已删除账号。升级时，若已经存在同名用户或组织，保留其权限和凭据，不提权，也不增加默认密码。离线 `migrate` 更新结构并回填历史账号邮箱，初始账号在应用启动时建立。

**默认密码是公开的弱密码。首次登录后应立即通过账户菜单的 Account security 更换，完成前应限制网络访问。** 当前提供换密提示，未强制首次换密。新建和修改的密码必须为 8 至 256 个 UTF-8 字节，初始密码仅在种子初始化时例外。密码不做截断、去空格或大小写转换。

新实例可以不配置 `OPENGIT_BOOTSTRAP`。需要继续使用旧激活流程时，启动前显式配置随机激活密钥或密钥文件，只能选一个来源。未提供时生成不可恢复的随机激活摘要，不输出激活密钥。已配置来源仍校验至少 24 字节。激活仍可创建额外管理员，持有密钥者应妥善保护它。

## CodeHub 站点用户映射

OpenGit 1.18.6 使用格式 36，提供七个站点 RPC。1.18.5 正式版使用格式 35，升级时会删除单仓委托的映射和凭据。使用旧协议的集成应先按[升级指南](deploy.md#1186-升级与回退)记录原有授权，升级后重新绑定用户、同步项目角色。已运行格式 36 的实例原地更新时，可沿用有效的站点凭据和现有映射。

管理员在可信主机签发站点令牌，写入对应站点的服务端凭据存储。站点接入和用户映射均可在零项目状态下完成。

```sh
og auth token create codehub --role 1 --service --scope code:read,site:manage --permanent -o /secure/codehub.token
```

只有实例管理员可以为无仓库绑定、角色为 1、范围恰好为 `code:read,site:manage` 的服务令牌指定 `--permanent`。永久凭据没有到期日，仍可轮换或撤销。轮换时须再次指定 `--permanent`。如果需要限定期限，将它替换为 `--ttl 秒数`。两者都省略时默认 90 天。

在 `MintToken` 和 `PrepareServiceTokenRotation` 中，`ttl = -1` 表示申请永久站点凭据，`ttl = 0` 采用默认期限，正数最多按 365 天计算。永久站点凭据的 `expires` 和身份自查的 `token_expires` 均为 0。轮换确认窗口仍为 5 分钟以内，映射用户凭据仍最多有效 60 秒。

令牌名称 `codehub` 是稳定的集成标识，同一 OpenGit 实例中不同受信平台必须使用不同名称。使用小写字母、数字、点、短横线或下划线，首字符为字母或数字，不能以点结尾或含连续的点，最长 80 字节。站点授权允许平台为账号换发个人身份，仅授予可信平台。平台凭据只用于站点操作与仓库目录，不允许直接读代码、执行 Git 或业务写入。

1. 通过可信 TLS 连接验证实例指纹、`GetTokenIdentity` 的服务标志、角色和范围，调用 `GetSiteIntegration` 固定集成标识。凭据轮换使用 `og auth token rotate`，更换管理员时使用同一标识重新签发并撤销旧凭据。映射独立于签发人和令牌 ID。
2. `ResolveSiteUser` 使用稳定的 `user_id`，优先复用已有映射或该主体原先开通的托管账号。每个集成内账号和用户一一对应。工号匹配需要 `GetSiteIntegration` 返回 `employee_id_matching = true`。仅有格式 36 或 1.18.6 版本号无法证明支持此字段。平台应先检查能力，再发起解析。
   - 平台提交受管工号 `employee_id`，去除两端空白后按 OpenGit 用户名规则精确比较，忽略 ASCII 大小写并保留前导零。仅工号命中即可自动关联，返回 `match_type = employee_id`。显示名、组织名和邮箱前缀不参与匹配。停用账号禁止绑定。
   - 平台也可提交可信邮箱 `email`。仅邮箱命中时须有当前非占位邮箱的验证记录，返回 `match_type = email`。两项指向同一账号时按工号匹配，无需额外邮箱证明。
   - 两项指向不同账号、目标已被其他主体绑定或仅命中无法证实的邮箱时，返回 `ALREADY_EXISTS`。不开户、不改映射。管理员核实后可用 `BindSiteUser` 指定可用登录名。手工绑定和解绑均不携带工号。没有命中时才创建无密码普通账号。
3. 映射本身不授予项目权限。仅在项目接入后使用 `SyncProjectMember`，传入用户 ID、映射登录名、仓库 ID、当前所有者与角色。新增授权仅限签发人拥有仓库管理权或该站点创建的仓库。角色 1 至 5 依次授予项目的读取至管理权限，0 删除该站点的授权。项目授权仅供该集成换发的用户凭据使用。用户直接登录、使用原生令牌、SSH 密钥或通过另一集成访问时均不能继承。修改时撤销对应短期令牌，保留原生协作者和其他授权。仓库转移清除该仓库的站点授权，站点身份继续保留。
4. 每次业务操作先检查 CodeHub 权限，再用 `ExchangeUserToken` 请求最小角色与权限集合。已存在的仓库必须先同步相应的站点成员授权，原生账号已有的更高角色不能扩大该站点的授权。凭据仅用于目标仓库，最长 60 秒且不超过站点凭据的期限。建仓例外，`repo` 为空、`owner` 为本人或本人管理的组织、角色为 5 且权限仅为 `repository:create`。新仓库可在对应站点的目录中发现，项目接入仍由 CodeHub 管理员单独决定。
5. 业务操作以映射用户署名，复核实际项目角色、分支和路径规则。用户凭据不得持久化、写入日志或返回浏览器。协议缺失、授权不足、站点身份不符或映射失效时必须停止操作。禁止退回站点令牌执行业务请求。映射用户更新已有分支时只允许快进，禁止覆盖已有标签。服务端以收到的提交图判定快进，HTTP 与 SSH 执行相同规则。原生账号的独立权限和推送策略不变。
6. 调用 `UnbindSiteUser` 时提交用户 ID 与预期登录名。重复解除可安全重试，解绑会撤销该映射的授权与用户凭据，保留开户记录、原生账号和历史署名。停用本地账号、撤销或轮换站点令牌后，旧凭据无法再发起请求。

## gRPC 接口

协议为 `opengit.v1.OpenGit`，字段见 [opengit.proto](../proto/opengit.proto)。远程调用要求 TLS。

| 方法 | 请求 | 返回与权限 |
| --- | --- | --- |
| `Health` | `Empty` | 无需 Bearer，返回就绪状态和 `instance_fingerprint` |
| `GetTokenIdentity` | `Empty` | 已认证令牌可查询自身登录名、服务标志、角色上限、权限列表、仓库范围及实例指纹 |
| `GetSiteIntegration` | `Empty` | 返回站点 ID、实例指纹和 `employee_id_matching` |
| `ResolveSiteUser` | `SiteUserRequest` | 使用 `user_id`、可信工号与邮箱自动匹配或开通，返回 `SiteUser` |
| `BindSiteUser` | `SiteUserRequest` | 确认已核实的登录名 |
| `UnbindSiteUser` | `SiteUserRequest` | 核对预期登录名并解除 |
| `ListSiteUserMappings` | `SiteUserQuery` | 按用户 ID 分页，传入上页 `next_cursor` 作为 `after`，默认 50，最多 200 |
| `SyncProjectMember` | `SiteProjectMember` | 单独设置或撤销站点成员角色 |
| `ExchangeUserToken` | `UserTokenRequest` | 返回本次操作所需的短期 `Credential` |
| `Activate`、`AcceptInvite` | `Signup { login, secret, email }` | 创建账号时必须提供邮箱，写入失败不会消耗密钥或邀请 |
| `GetAccountEmail` | `Empty` | 完整个人身份，返回本人的 `AccountEmail { email, placeholder }` |
| `UpdateAccountEmail` | `AccountEmail { email }` | 完整个人身份，只更新本人账号邮箱，占位标记由服务端管理 |
| `Register` | `PasswordCredentials { login, password, email }` | 无需 Bearer，创建普通用户，返回一次性 `Credential` |
| `PasswordLogin` | `PasswordCredentials { login, password }` | 无需 Bearer，`login` 接受用户名或邮箱，验证密码后签发完整个人 Token |
| `BeginPasswordLogin`、`CompletePasswordLogin` | `PasswordCredentials`、`TwoFactorLogin` | 无需 Bearer。启用 2FA 时第一步返回短期 challenge，第二步验证 TOTP 或恢复码后签发 Token |
| `RegisterWithEmailVerification`、`RequestAccountEmailVerification`、`VerifyAccountEmail` | `PasswordCredentials`、`Empty`、`EmailAction` | 注册策略要求验证时创建待验证账号，重发或消费一次性邮箱令牌 |
| `RequestPasswordReset`、`CompletePasswordReset` | `PasswordResetRequest`、`PasswordResetCompletion` | 无需 Bearer。申请返回恒定投影，只有已验证账号邮箱可以消费重置令牌 |
| `GetRegistrationPolicy`、`UpdateRegistrationPolicy` | `Empty`、`RegistrationPolicy` | 仅实例管理员读取或更新公开注册策略 |
| `GetTwoFactorStatus`、`BeginTwoFactorSetup`、`ConfirmTwoFactorSetup`、`DisableTwoFactor` | `Empty`、`TwoFactorSetupRequest`、`TwoFactorCode`、`TwoFactorDisable` | 完整个人身份读取、设置、确认或关闭本人的 TOTP |
| `ChangePassword` | `PasswordChange { current_password, password }` | 需当前账号完整个人 Token 和当前密码，返回 `Empty` |
| `ListKeyUsage` | `Empty` | 完整个人身份，返回本人密钥的 `DeployKeys` 及使用记录 |
| `AddSshKey` | `NewSshKey { title, public_key }` | 完整个人身份，返回新登记的 `SshKey` |
| `SetSshKeyExpiry` | `DeployKey { id, expires }` | 完整个人身份，仅修改本人密钥，返回 `DeployKey` |
| `DeleteSshKey` | `Key { id }` | 完整个人身份，仅删除本人密钥，返回 `Empty` |

用户名使用既有命名规则，长度 1 至 80 个 ASCII 字符，转换为小写。注册不能指定 admin 或角色，用户名或邮箱重复返回 `ALREADY_EXISTS`，密码不合要求返回 `INVALID_ARGUMENT`。不存在、禁用、未设置密码及错误密码返回相同的 `UNAUTHENTICATED`。

密码通过现有 ring 的 PBKDF2-HMAC-SHA256 处理，600000 次迭代，每次设置生成独立 16 字节安全随机盐，保存 32 字节摘要及参数，不保存密码明文。不存在与禁用用户也执行密码派生。

每个服务进程按来源限制每分钟 30 次密码登录和 10 次注册，同账号的 PasswordLogin、BeginPasswordLogin、改密、验证邮件补发时的原密码核对及两步验证设置和关闭时的密码核对共享每分钟 10 次预算，用户名和邮箱合并计数。失败请求也计数，超过返回 `RESOURCE_EXHAUSTED`。这些限制独立于通用 `OPENGIT_RATE_PER_MINUTE`，进程重启清空计数。当前 Web BFF 到后端的请求共享 BFF 来源预算，部署多个入口时仍共享账号预算。

核心改密接口会撤销当前账号的其他全部个人及服务 Token，保留本次调用 Token。通过 Web 改密成功后，Web 还会撤销该账号在此实例上的全部 Web 会话，清除事件游标并取消活动流。当前浏览器也需要用新密码重新登录。SSH 公钥不随改密撤销。调用方应提前安排机器人与 Git 凭据更新。

已有仅凭 Token 创建的用户没有密码，继续使用原有 Token。没有已验证账号邮箱的用户不能使用邮箱找回密码，也不能把 Token 账号转换为密码账号。

## 实例绑定与能力协商

在已信任的 TLS 站点上先调用 `Health`，核对 `instance_fingerprint` 再发送 Bearer。指纹为实例代次加固定前缀后的 SHA-256 小写十六进制摘要，重启不变，整库恢复后需要重新核实绑定。它不能替代服务器证书校验。旧版服务的空指纹或 `UNIMPLEMENTED` 不能用于受限身份绑定。

`GetTokenIdentity(Empty)` 返回 `login`、`service`、`role`、`scopes`、`repo`、`capabilities` 和相同的 `instance_fingerprint`，并返回 `token_status` 与 `token_expires`。它不接收用户标识，也不返回令牌、令牌 ID 或其他用户资料。撤销和账号禁用按每次请求重新校验，直接返回 `UNAUTHENTICATED`。站点管理凭据和短期用户凭据到期后无法自查。其他过期令牌仍可查询自身身份，状态为 `expired`，能力列表为空，其他调用仍返回 `UNAUTHENTICATED`。仓库字段为空表示未限制到特定仓库，空权限列表表示没有额外的操作范围限制。访问仓库、目录和文件仍需逐项授权。

`GetCapabilities(CapabilityQuery)` 用于能力协商。`repo` 为空时返回实例级能力，填写 owner/name 或稳定 ID 时返回该仓库的有效 role 和能力。响应同时带有 `protocol_version`、`instance_fingerprint`、规范化后的 `repo`、实际 scope 和 provider-neutral 能力名。仓库查询使用 `members.*`、`policy.*` 表示协作者和仓库规则，实例查询使用 `organization.members.*`、`organization.policy.*` 表示组织接口，例如 `code.read`、`git.fetch`、`git.push`、`organization.members.write` 和 `audit.read`。`webhooks.read` 只有 role 5 的个人仓库管理员才会声明。匿名调用只会看到公开读取能力。服务端仍是最终授权方，客户端不得把能力列表当作对具体路径、分支或资源的永久承诺。

面向代码浏览的集成可以签发 `role=1` 且仅有 `code:read` 的令牌。需要完整 SCM 能力时，按实际工作流签发个人令牌或受限个人令牌，并组合 `code:*`、`issues:*`、`reviews:write`、`releases:*`、`members:*`、`policy:*`、`webhooks:*`、`git:*`、`archive:*` 和 `lfs:*` scope。普通服务令牌不能代替成员的个人令牌。CodeHub 只使用上述站点接入方式。受限令牌仍无法访问 `Profile` 或 `ListTokens`。可以先用 `ReadCode` 的 `resolve` 操作解析可达提交，返回值仅含提交 `oid` 与仓库身份，然后按该提交读取获准的路径。每次读取均需核对响应的 `repository_id` 与 `owner`，以便识别查询之间的转移。路径限制继续适用于目录、文件、日志和归档。

支持幂等键的写入会返回或保存 `OperationReceipt`。其中 `result` 是原响应的 protobuf 编码，`result_type` 是完整消息名。调用方应在同一令牌、方法和键下重试，先检查回执再决定是否重新发起请求。短期用户凭据按同一映射、所有者、仓库、角色和权限集合确定调用身份，解除后重建的映射不复用原回执。回执不会延长令牌有效期，也不会绕过当前仓库权限和保护规则。

## Web BFF 接口

所有写请求均需同源 `Origin`、CSRF Cookie 和 `x-csrf-token`，先请求 `GET /api/auth/csrf`。JSON 请求体上限 8192 字节，单把 SSH 密钥的修改和删除上限为 512 字节，拒绝多余字段。

| 路径 | JSON 字段 | 成功响应 |
| --- | --- | --- |
| `GET /api/session` | 无 | 200，实时核验本人身份，返回登录名与最晚到期时间 |
| `POST /api/auth/login` | `login`, `password`，可选布尔值 `remember` | 200，用户与到期时间 |
| `POST /api/auth/register` | `login`, `email`, `password` | 201，普通用户与到期时间 |
| `POST /api/auth/forgot-password` | `email` | 202，恒定成功投影，不透露账号是否存在 |
| `POST /api/auth/reset-password` | `token`, `password` | 200，重置成功并撤销该账号的 Web 会话 |
| `POST /api/auth/email-verification` | `token` | 200，验证成功后建立 HttpOnly 会话 |
| `POST /api/auth/resend-verification` | 无 | 200，当前账号邮箱的验证邮件状态 |
| `POST /api/auth/two-factor` | `challenge`, `code` | 200，完成两步登录并建立 HttpOnly 会话 |
| `GET/PATCH /api/account/email` | 读取无参数，更新只传 `email` | 200，返回本人邮箱及 `placeholder` |
| `GET/POST/PUT/DELETE /api/account/two-factor` | 读取无参数，设置传 `password`，确认传 `code`，禁用传 `password` 和 `code` | 200，TOTP 状态、手工密钥、恢复码或禁用结果 |
| `POST /api/auth/password` | `currentPassword`, `password` | 204 |
| `POST /api/auth/session` | `token`，可选布尔值 `remember` | 200，保留既有 Token 登录 |
| `POST /api/auth/logout` | 无 | 204，删除当前 Web 会话 |
| `GET /api/account/tokens` | 无 | 200，`data.tokens` 为本人令牌摘要列表 |
| `POST /api/account/tokens` | `repo`, `role`, `ttl`, `service`, `name`, `scopes` | 201，一次性返回明文、ID、到期时间与服务令牌标志 |
| `DELETE /api/account/tokens?id=…` | 查询参数为令牌 ID | 204，撤销指定令牌 |
| `GET /api/account/ssh-keys` | 无 | 200，`data.keys` 为本人的 SSH 密钥摘要列表 |
| `POST /api/account/ssh-keys` | `title`, `publicKey` | 201，`data.key` 为新密钥摘要 |
| `PATCH /api/account/ssh-keys/[id]` | `expires` 为未来的 Unix 秒或 0 | 200，`data.key` 为更新后的密钥摘要 |
| `DELETE /api/account/ssh-keys/[id]` | 无 | 204，删除指定的个人密钥 |

登录和注册会轮换 Web 会话与 CSRF，浏览器只接收不透明 HttpOnly Cookie。会话使用的 Token 加密保存在服务端 SQLite，登录和注册响应不返回 Token 或密码。创建令牌时，个人设置表单显式发送空仓库、角色上限 `"5"`、字符串形式的有效秒数、`service: false`、名称和空权限范围数组。只有创建响应包含新令牌明文。

### 保持登录与撤销

- 密码和个人 Token 登录默认勾选「保持登录 30 天」。取消勾选会发送 `remember: false`，浏览器收到的会话 Cookie 不设持久期限。使用共享设备时请主动退出，部分浏览器可以恢复上次会话。注册成功及省略该字段的登录默认使用持久 Cookie。
- 自 1.7.7 起，新 Web 会话最长 30 天，连续 7 天没有续期请求即失效。正常访问和应用页可见时的通知请求会延长闲置期限，最晚到期时间固定。后台任务和事件流心跳只检查会话，不续期。
- 重新部署时保留 Web 持久卷、会话密钥与访问域名。仍有效的旧会话沿用原最晚到期时间，下次登录使用新期限。升级不会恢复已过期或已撤销的会话。已有有效会话访问 `/login` 时会回到首页。
- 退出只注销当前 Web 会话。管理员禁用账号或撤销对应 Token 后，下一次身份和资源请求即被拒绝。撤掉单个仓库的权限只影响该仓库。已连接的事件流由上游定期复核授权，Web 在发送心跳和事件前也检查本地会话。
- 签发时 `ttl` 为 0 的个人 Token 默认有效期为 90 天，Web 创建表单默认提交 30 天。退出 Web 不会撤销个人 Token。Token 提前到期时，对应 Web 会话也无法继续使用。

## 个人资料与界面

从右上角账号菜单进入「个人设置」。下方的「文档」向所有已登录用户开放，包括手册中的部署记录。未登录访问 `/docs` 或章节会跳转到登录页，直接请求搜索索引或静态资源返回 401。所有设置页沿用全站顶栏，点击 OpenGit 标志返回首页。

- **个人资料** `/account/preferences` 显示用户名、显示名称、角色、可更换的账号邮箱、本人通知邮箱及其验证状态，并支持编辑公开简介、状态和网站。[个人资料页](web-routes.md) `/{login}` 展示当前会话可见的资料，并按最近更新时间列出该账号名下的公开仓库。即使本人和协作者有权访问私有仓库，个人资料页也不会列出它们。选择「随机生成头像」即可更新头像。像素图案在本地绘制，只有服务器可以随机生成头像种子。界面不支持上传图片或填写外部地址。其他设备在下次加载时可见。
- **界面偏好** `/account/interface` 使用站内下拉菜单。选择语言后立即保存并刷新当前地址，保留查询参数和锚点。保存失败时可重试。语言的选择与回退规则见[个人语言偏好](#个人语言偏好)。
- 在**账户安全** `/account/security` 点击「修改密码」，在弹窗中输入当前密码、新密码并确认。取消或按 Esc 会清空输入。改密成功后，所有设备都需要使用新密码重新登录。此页也可重发账号邮箱验证、设置或关闭本地 TOTP、查看当前会话的最晚到期时间和退出登录。

## 邮件通知

实例管理员在 **Admin → 系统配置 → 系统邮箱**（`/admin/settings?section=mail`）查看发信状态与已保存的配置摘要。点击「编辑 SMTP 设置」，在弹窗中填写发件地址、SMTP 主机、连接安全、端口及所需的认证信息，勾选「开启系统发信」并保存。取消或按 Esc 关闭时会清空草稿和输入的密码。系统发信默认关闭。外部服务器使用 TLS（通常为 465）或强制 STARTTLS（通常为 587）。仅同一网络命名空间中的 `127.0.0.1` 和 `::1` 可使用无认证的本地明文中继。

密码只写，页面和 API 仅显示是否已设置。主机、端口、安全模式或用户名改变后，需重新填写认证密码。停用系统邮箱或改变上述连接参数、发件地址时会清空待发队列并作废待验证的验证码。保存设置不会自动发信。

在弹窗外的「测试邮件」中输入一个收件邮箱，点击「发送测试邮件」。每名管理员每分钟最多尝试 3 次。测试使用已启用的系统邮箱，邮件内容固定，不改变收件人的通知设置。成功表示 SMTP 服务器已接受邮件，最终送达请检查收件箱和垃圾邮件。若请求超时，请先查收再决定是否重发。

用户在 **个人设置 → 通知** `/account/notifications` 填写收件地址，发送并输入六位验证码。验证码有效期 10 分钟，每分钟最多重发一次，连续输错 5 次需重新申请。更换地址需要重新验证。收件地址只对本人可见，其他账号的资料查询和用户列表不返回该字段。

系统只为验证完成后新增的仓库事件通知排队发信，遵循原有关注、提及和静音规则。[导入结果](imports.md#查看导入结果)只发送到发起人的站内收件箱。邮件提醒用户登录 OpenGit 查看，不包含私有仓库名称、评论或代码。关闭个人邮件通知不影响顶栏铃铛和站内收件箱。

| 请求 | 用途 |
| --- | --- |
| `POST /api/account/avatar` | 空对象，仅为本人随机生成新头像 |
| `GET /api/account/avatar?login=alice` | 按账号名批量获取公开头像种子，每次最多 80 项 |
| `GET /api/users/{login}` | 读取当前会话可见的公开资料和置顶仓库 |
| `GET/PATCH /api/account/profile` | 读取或修改本人的公开资料，修改带资料版本号 |
| `GET/PUT /api/account/pinned-repositories` | 读取或替换本人的置顶偏好，最多 6 个并带版本号，个人资料页的公开仓库列表独立于此偏好 |
| `GET/PATCH /api/account/notifications` | 查询或修改本人的 `email` 和 `enabled`，更新时不接受验证状态 |
| `POST /api/account/notifications/verify` | 提交 `code` 确认收件地址 |
| `GET/PATCH /api/admin/mail` | 仅实例管理员可读写系统发信配置，响应中不含密码 |
| `POST /api/admin/mail/test` | 仅实例管理员可用。只传 `recipient`，由 `SendTestEmail` 发信，成功时返回 `data.sent=true` |

以上写操作均需同源请求和 CSRF 校验。真实环境通过配套核心提供的 RPC 读写，需要先升级核心至[数据库格式 23](database.md#升级当前实例)。组织活动邮件开关位于[组织设置](org.md)的「通知」页 `/{org}?tab=notifications`，组织成员可查看，只有组织所有者可以修改。

## Web 管理员访问

实例管理员以账号的 `admin` 属性识别。初始 `opengit` 账号拥有该属性，普通注册无法指定该属性。仓库的 admin 角色只管理该仓库，不授予实例管理员权限。

点击 OpenGit 标志返回个人主页，右上角账户菜单提供[星标仓库](../web/README.md#个人主页与星标仓库)和个人设置。真实模式下，共享布局使用当前用户令牌读取 Profile，再决定是否显示顶部 Admin。管理员可在个人设置中进入审计日志，在 Admin 页面进入健康状态、系统配置、组织管理、仓库管理、项目管理、用户管理和[运维](upkeep.md#web-运维)。管理页面和 BFF 分别重新验证当前管理员身份，底层 Stats、GetMonitoring 和 Audit 继续执行后端授权，旧会话保存的 `admin` 标记不作为授权依据。管理链接使用整页导航重新请求，管理员撤权后，后续管理请求即被拒绝。已打开页面中先前合法读取的内容不会被远端主动抹除，刷新或再次访问时重新授权。

| 路径 | 行为 |
| --- | --- |
| `/admin/health`、`/admin/settings`、`/admin/organizations`、`/admin/repositories`、`/admin/projects`、`/admin/users`、`/admin/operations`、`/account/audit` | 匿名跳转登录，普通用户或仓库管理员返回 404 |
| `GET/PATCH/POST /api/admin/settings/object-storage` | 完整权限的实例管理员读取脱敏的[资源文件存储配置](upkeep.md#资源文件存储)、保存更改或测试本地目录和 S3 的读写权限。保存和测试均需同源 CSRF 凭据与当前版本，版本冲突返回 409 |
| `GET/PATCH /api/admin/settings/deployment` | 完整权限的实例管理员读写[部署配置](upkeep.md#部署配置)。写入需同源 CSRF 凭据、单组字段和所属服务的版本。过期版本返回 409，不返回密钥或文件路径 |
| `GET/PATCH /api/admin/settings/registration` | 管理员从系统配置的注册策略分区选择开放、验证邮箱、仅限邀请或关闭注册。写入需同源 CSRF 凭据和当前正整数版本，冲突返回 409 |
| `GET/PATCH /api/admin/settings` | 仅实例管理员可读写[系统配置](upkeep.md#系统配置与限流)。写入需同源 CSRF 凭据和完整配置，版本冲突返回 409 |
| `GET /api/admin/operations` | 仅实例管理员可读。返回索引状态、最近巡检与回收摘要和本人任务的 ID、类型、状态、尝试次数与更新时间，省略任务参数、租约和原始错误 |
| `POST /api/admin/operations` | 实例管理员通过同源 CSRF 校验后，以 `action` 指定 `rebuild-index`、`backup`、`maintenance`、`cancel-task` 或 `retry-task` |
| `POST /api/admin/service-token` | 实例管理员通过同源 CSRF 校验后，使用 `action=prepare` 和本人服务令牌的 `id`、`ttl` 获取新令牌与签名回执。用 `action=rotate` 原样提交 `rotation`，其中 `proof` 使用 Base64 编码。BFF 将回执直接传给 `RotateServiceToken`，成功返回 204 |
| `GET /api/admin/health` | 匿名 401，非实例管理员 403，成功返回真实统计与监控投影 |
| `GET /api/admin/audit?after=0&limit=50` | 同样检查权限，返回真实领域事件和后续游标 |

所有管理 BFF 响应设置 `private, no-store`。审计游标为非负 int64 字符串，`limit` 为 1 至 100，默认 50。重复参数、未知参数或非法取值返回 400。计数和事件编号保持十进制字符串，避免浏览器整数精度丢失。

健康页面显示真实数据库、格式版本、用户及仓库数量、请求/错误计数、订阅与传输合计、可用空间、运行时间和 P95。计数以当前进程生命周期为范围，统计与监控使用两个独立请求，采样不保证同一瞬间。未配置兼容版本或旧服务没有提供采样时间时显示未知，上游故障明确失败，不回退到演示数据。

审计页面按事件 ID 升序分页，显示动作、账号、仓库 ID、工作项编号和时间。它使用 Audit 领域事件，不代表全部拒绝请求，也没有逐条动作结果字段。原始 detail、令牌、数据库路径和维护失败明细不返回浏览器。页面显示事件代次，实例恢复后应从第一页重新读取。fixture 模式保留独立角色预览和样例，不作为真实权限验收。

### 仓库管理

在 **Admin → 仓库管理**（`/admin/repositories`）中，实例管理员可按 `所有者/仓库名` 的部分文字搜索，或按所有者和仓库状态筛选。默认列表包括正常和已归档的仓库，已删除的仓库单独列在回收站。管理员可以查看跨所有者的仓库摘要。只有原本具备仓库读取权限时，才能通过列表链接打开仓库内容。

- **新增**。指定已启用的个人账号或组织作为所有者，填写仓库名、简介并选择可见性。默认分支为 `main`，可选择初始化 README。
- **编辑与归档**。可在弹窗中修改名称、简介和可见性。改为公开后，其他人也可读取仓库。归档后仓库只读，需先取消归档才能编辑。
- **删除与恢复**。删除时输入完整的 `所有者/仓库名` 确认。仓库移入回收站，同时撤销部署密钥并删除 Webhook 订阅。恢复仓库不会恢复这些密钥或订阅。

| 仓库管理接口 | 请求与结果 |
| --- | --- |
| `GET /api/admin/repositories` | `q` 匹配仓库路径，`owner` 精确匹配所有者。`state` 可选 `active`、`archived` 或 `deleted`，留空包含正常和已归档仓库。用 `limit`（1 至 200，默认 20）控制页大小。结果在 `data.repositories`，将 `data.nextAfter` 传给下一页的 `after`，末页为 `null` |
| `POST /api/admin/repositories` | 传 `owner`、`name`、`description` 和布尔值 `public`、`readme`，成功返回 201 和 `data.repository` |
| `PATCH /api/admin/repositories/{id}` | 传 `version`，并选择一项操作。编辑时传要修改的 `name`、`description` 或 `public`，归档或取消归档时传 `archived`，恢复时传 `restore: true` 和 `confirmName`。成功返回 `data.repository` |
| `DELETE /api/admin/repositories/{id}` | 传 `version` 和 `confirmName`，成功移入回收站后返回 204 |

写入要求当前实例管理员身份和同源 CSRF 证明。已有仓库使用稳定 ID 与当前版本的十进制字符串。`confirmName` 必须与当前的 `所有者/仓库名` 完全一致。遇到版本冲突或提交结果不明时，请刷新列表核对。

### 组织管理、项目管理与用户管理

三个管理页面默认每页显示 20 条，翻页保留筛选条件，重新搜索从首页开始。各项操作均需二次确认，取消时不提交。实例管理员可以管理其他所有者名下的组织和项目，管理权限本身不授予组织成员身份、私有仓库读取权或项目看板访问权。

**Admin → 组织管理** 支持按名称或简介搜索。新增组织时，当前管理员自动成为所有者。编辑时可同时修改组织名和简介。组织详情页可直接进入按该组织筛选的仓库管理和项目管理列表。[组织改名](org.md#改名)会更新所属仓库和项目的访问地址。删除前需输入当前组织名。只要还有仓库（包括回收站中的仓库）、项目（包括已关闭项目）或待接收的仓库转移，就无法删除组织。

**Admin → 项目管理** 支持按关键词和所有者筛选。新增时填写已启用的用户名或组织名作为所有者。可以编辑项目名和简介，也可以关闭项目以暂停看板写入。勾选「包含已关闭」后搜索即可找到并重新打开项目。删除前需输入完整的 `所有者/项目名`，确认后将删除[看板的列、迭代、卡片和备注](projects.md#关闭与删除)，仓库中的原始 Issue 和合并请求会保留。

| 组织和项目管理接口 | 请求与结果 |
| --- | --- |
| `GET /api/admin/organizations`、`GET /api/admin/projects` | 可传 `q`、`after`、`limit`（1 至 200）。项目可另传 `owner`、`closed=1`（包含已关闭项目）。下一页使用 `data.nextAfter`，末页为 `null` |
| `POST /api/admin/organizations`、`POST /api/admin/projects` | 传 `name`、`description`，项目还需 `owner`。成功返回 201 和 `data.organization` 或 `data.project` |
| `PATCH /api/admin/organizations/{org}` | 从列表或详情取出原始的 `name`、`description`、`avatarSeed` 组成 `expected`，另传要修改的 `name` 或 `description`，返回 `data.organization` |
| `PATCH /api/admin/projects/{id}` | 用稳定 ID 定位项目，传十进制字符串 `version`，另传要修改的 `name`、`description`，或单独传布尔值 `closed`，返回 `data.project` |
| `DELETE /api/admin/organizations/{org}`、`DELETE /api/admin/projects/{id}` | 传再次输入的 `confirmName` 和对应的 `expected` 或 `version`，成功返回 204 |

组织原资料或项目版本不匹配时，服务会拒绝写入。请刷新列表，核对最新资料后再操作。

在 **Admin → 用户管理** 中按用户名搜索，选择操作并核对目标账号和影响。列表显示账号邮箱，桌面端单独成列，窄屏显示在用户名下方，长地址自动换行。列表不显示密码或令牌。新增和分配角色可返回修改。管理员不能在这里禁用、删除自己或变更自己的角色。

- **新增用户**。填写用户名、唯一账号邮箱和初始密码，默认创建普通用户。管理员直接建立本地账号，不受公开注册开关限制，提供的邮箱视为已验证。请先确认邮箱归属，安全交付密码并提醒用户首次登录后改密。创建不会签发令牌或发送密码。
- **分配角色**。选择普通用户或实例管理员。授予管理员权限要求已有本地密码，账号邮箱已验证或为系统占位邮箱。角色变更撤销服务令牌、待处理的两步验证挑战和重置链接。可用密码登录的用户需要重新登录，旧个人令牌失效。仅凭令牌登录的旧管理员降级后保留普通用户的个人令牌。
- **禁用与启用**。禁用会撤销令牌和 SSH 密钥并阻止登录。启用后需重新登录、签发令牌或登记密钥。必须先为组织保留另一位可用的所有者。
- **删除**。输入目标用户名再确认，操作不可撤销。先处理名下仓库（包括回收站）、待接收的仓库转移、项目、站点映射及组织最后一位所有者的交接。删除会移除账号凭据、个人资料、成员关系和授权，释放账号邮箱。保留历史署名并永久保留原用户名，以免新账号继承历史身份。通过 Web 删除还会清理本实例 Web 存储中该账号的第三方凭证、导入任务和导入通知，外部平台上的令牌需在对应平台撤销。

| 用户管理接口 | 请求与结果 |
| --- | --- |
| `GET /api/admin/users` | 可选 `q`、`after`（非负偏移）、`limit`（1 至 200）。`data.users` 包含当页用户的账号邮箱 `email`，`meta.nextAfter` 为下一页偏移字符串，末页为 `null` |
| `POST /api/admin/users` | 传 `login`、`email`、`password`、可选布尔值 `admin`，成功返回 201 和 `data.user` |
| `PATCH /api/admin/users` | 传 `login`，另传 `admin` 或 `disabled` 其中一个布尔值，成功返回 204 |
| `DELETE /api/admin/users` | 传 `login` 和再次输入的 `confirmLogin`，成功返回 204 |

写入要求同源 CSRF 证明和当前实例管理员身份。请求结果不明时请刷新列表核对，避免重复提交。

## 备份与验收

格式 13 追加 `passwords` 表，便携备份同时保存密码摘要、盐、参数与一次性初始化标记。密码凭据属于敏感数据，应保护整库备份。单仓恢复不回滚身份和密码。整库恢复优先给有效的原有管理员签发恢复 Token，只有初始管理员可用时才选择它。

后端真实进程用例位于源码的 `tests/scenarios/passwords.rs` 与 `tests/scenarios/account_email.rs`，账号邮箱动作的单元和 SMTP 回环用例位于 `crates/core/src/account_security.rs` 与 `crates/core/src/mail_tests.rs`。双向恢复与 PostgreSQL 用例进入 `packaging/check-postgres.sh`。Web `web/tests/auth-live.spec.ts` 由完整临时 TLS runner 执行，覆盖默认管理员、注册、重复与非法字段、改密弹窗校验、跨会话撤权和 CSRF。邮箱验证、密码找回和 TOTP 的真实浏览器验收使用一次性 OpenGit、Web 与 SMTP 回环实例，覆盖 390px 注册、验证、重置、重新登录和两步登录流程。测试实例均为临时资源，实际集群部署验收单独记录。


## 个人语言偏好

Web 首批支持简体中文和英语，匿名或账号设置为 `auto` 时根据请求 `Accept-Language` 选择。个人设置的「界面偏好」可保存 `zh-CN`、`en` 或 `auto`。显式偏好跨会话与设备保持，其他设备或标签页在下次导航或刷新时生效。

本人 gRPC `GetUserPreferences(Empty)` 与 `UpdateUserPreferences(UserPreferences)` 仅接收 `language`，身份来自当前认证上下文，不接收账号名。普通完整用户令牌与管理员均可修改自己的偏好，仓库受限、服务和 scope 受限令牌拒绝访问。不在公开 Profile 或用户列表暴露私人设置。

BFF `GET/PATCH /api/account/preferences` 要求有效会话，PATCH 继续要求同源及 CSRF，只接受单个合法 `language` 字段，JSON 上限为 512 字节。响应含 `language` 与本请求 `resolvedLanguage`，沿用 private/no-store envelope。读取失败时设置页不显示可保存表单，保存失败保留草稿供重试。

格式 14 追加 `user_preferences` 表。整库快照包含偏好，跨 SQLite/PostgreSQL 恢复保持，单仓恢复不覆盖账号设置。升级应先验证配套备份，再部署后端与 Web，旧格式二进制不能直接用于格式 14 数据库。
