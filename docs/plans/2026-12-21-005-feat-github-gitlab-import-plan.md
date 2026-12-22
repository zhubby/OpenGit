---
title: "OpenGit 从 GitHub 和 GitLab 导入仓库"
type: feat
status: implemented
date: 2026-12-21
revision: 3
---

<!--
[INPUT]: 从 GitHub 和 GitLab 导入仓库的需求、现有 og 迁入实现、OpenGit 权限与 Git 传输契约、两个平台的官方文档。
[OUTPUT]: 单仓导入路径、数据边界、平台调度与授权设计、分期依赖、失败恢复和验收矩阵。
[POS]: M3 仓库迁入与 Web 工作流的实施与验收依据，实测范围见验收记录。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 从 GitHub 和 GitLab 导入仓库

用户在 OpenGit 选择「导入仓库」，粘贴源项目地址，确认目标和可见范围，完成后能直接浏览、克隆并继续开发。验收以**从 OpenGit 全新克隆、默认分支正确、全部选定引用的对象 ID 与预览快照一致**为准。全程只读访问来源。

P0、P1 和 P2 已在 1.7 开发版实现。下表列出各阶段的验收目标。使用方式见[导入指南](../imports.md)，实测范围见[验收记录](../validation.md)。首批解决单仓一次性迁入，连续同步沿用[镜像流程](../mirrors.md)。导入不修改原仓库、远端设置或 Webhook，也不自动切换团队的推送地址。

## 交付顺序

| 阶段 | 用户能完成的事 | 完成条件 |
| --- | --- | --- |
| P0 · 单仓代码 | 从 GitHub.com、GitLab.com 或用户配置的自建 GitLab 通过 HTTPS 导入公开或私有仓库。Web 和 `og` 共用核验逻辑 | 两个平台均走通预检、建仓、导入、回读与中断恢复。只创建本人或有建仓权组织下的新私有仓库 |
| P1 · 大文件 | 把所有选定历史里的 Git LFS 文件一起迁入，失败后只补缺失对象 | 在无法访问来源且无本地缓存的客户端仍能取得当前及历史版本，逐个核对长度和 SHA-256 |
| P2 · 协作历史 | 按需迁入标签、里程碑、Issue、PR/MR、普通评论和能准确表示的评审 | 记录按原作者和来源编号可追溯，重跑不重复，私密内容不会扩大可见范围 |
| 后续候选 | 授权后列出可访问项目、组织批量选择、GitHub Enterprise Server、Release 与附件、Wiki | 根据单仓结果单独排期。现有 `og repo import-batch` 继续可用 |

Git 数据包含默认分支、所有可读取的 `refs/heads/*`、`refs/tags/*`、`refs/notes/*` 及其可达对象。保留提交、作者、时间、签名原文和附注标签对象，不改写历史。PR/MR 临时引用、隐藏引用、不可达对象、服务端配置、协作者、密钥、Webhook、CI 运行记录与制品不在此范围。工作流文件随 Git 保存，不执行。子模块只保留 gitlink 与 `.gitmodules`，结果列出仍依赖的外部仓库，不递归访问。

## 实施前的基础与缺口

| 已核对的入口 | 本次计划如何使用 |
| --- | --- |
| [CLI 指南](../cli.md)和 [mirror.rs](../../crates/cli/src/mirror.rs) 的 `import_one`、`resume_target`、`batch` | 已可用标准 Git URL 迁入两个平台。抽出来源读取、快照和原子推送，增加只读预检与持久核验。保留旧命令的 SSH、本机绝对路径、`--branch`、`--resume` 与清单兼容 |
| [建仓](../../crates/core/src/repos.rs)、[组织默认角色](../../crates/core/src/teams.rs)和[幂等处理](../../crates/core/src/store.rs) | 复用 `CreateRepository` 的完整个人身份和本人或组织 owner 检查。请求键按令牌和方法区分，重放返回缓存响应，须再按 ID 回读现态 |
| [Git 会话](../../crates/core/src/transport.rs)、[发布事务](../../crates/core/src/git.rs)和[协议限制](../compatibility.md) | 复用隔离验包、配额、按仓写锁、规则和空仓版本检查。目标代码只从既有 Git 通道写入 |
| [建仓表单](../../web/components/repository-form.tsx)、[仓库 BFF](../../web/app/api/repos/route.ts)和[会话](../../web/lib/auth/session.ts) | 当前建仓默认勾选 README，普通建仓路由拒绝幂等键。导入使用独立表单与固定请求，保留普通建仓行为 |
| [LFS](../lfs.md)、[离线历史导入](../history.md)和[历史协议](../../proto/history.proto) | 现有 Git 导入只搬运 LFS 指针。协作导入支持 GitHub 离线 JSON 与通用 JSONL，仍需平台在线采集、GitLab 映射和历史详情回看 |

现有 CLI 在已登录、已安装 Git 和 `git-remote-opengit` 的受信客户端上可按下例使用。示例地址和目标名是占位值，执行会建仓。私有源使用本机凭证助手。

```sh
og repo import https://github.com/example/lib.git acme/lib
og repo import https://gitlab.com/example/subgroup/api.git acme/api
```

## P0 用户路径

1. 在仓库列表和新建仓库页提供「从 GitHub / GitLab 导入」入口。进入独立的 `/repos/import`。未配置导入客户端时展示 CLI 指引，演示模式不能发起真实任务。
2. 粘贴项目首页或 HTTPS 克隆地址。识别 `github.com/owner/repo` 与 GitLab 多级群组，兼容末尾的 `.git` 或斜杠。自建实例按本人凭证配置中保存的主机、端口、相对路径和部署提供的 CA 解析。拒绝文件页、分支页、凭证、查询串和片段，展示最终读取的主机与项目路径。
3. 公开源允许匿名读取。私有源先在本人凭证管理中为对应站点保存只读 Token，导入表单只传凭证 ID。暂不接受密码、SSH 密钥或 OAuth 登录。GitHub 建议限定到所选仓库并只读 Contents，GitLab 传统 PAT 使用 `read_repository`。组织审批或凭证不足时提示核对来源访问权。P0 无需列举账号仓库，也无需上游写权限。
4. 选择本人或有建仓权的组织，默认取项目末段为目标名称，预览规范化后的全名。GitLab 的群组层级不会自动创建 OpenGit 组织。重名、保留路径或非法名称要求改名，绝不接管已有同名空仓。组织目标展示 owner 与默认成员角色，明确谁能读写。私有仓库仍受组织授权影响。
5. 点击「检查导入」。先检查目标权限、来源地址、服务能力和远端引用，再下载到临时裸仓，展示下载阶段、默认分支、三类引用数、可达对象量、体积、子模块及 LFS 检测结果。明确预检会下载代码、占用临时空间，不创建目标仓库。不可测的数据标为未知。
6. 点击「确认导入」后才建仓、推送并核验。页面可关闭和重新进入，展示当前阶段、预检统计、取消入口与可执行的恢复操作。完成页显示快照时间、目标链接、克隆地址、已核对的引用数和未迁入项目。界面支持简体中文和英文，320 px 可操作，错误后只保留非敏感输入。

**预检边界**

- 先查 `HealthInfo.import_empty_guard`。旧服务缺少空仓保护时在抓取前退出。Web 另检查导入授权能力和执行器可用性。
- 仅接受 SHA-1 仓库。解析上游 HEAD 的符号指向，无法确定时由用户填写真实分支后重新检查。无分支的来源不能导入，可另走普通建仓。禁止擅自生成 `main` 提交。
- 在独立空模板裸仓拉取允许的三类引用，关闭钩子、子模块递归和重定向，不检出工作树。对照来源公告和实际下载清单，出现变化重新预览。冻结实际引用全名及原始 OID 的有序清单、默认分支、来源、时间和摘要。分支与 notes 必须指向提交，附注标签用标签对象 ID，排除 `HEAD` 与辅助的 `^{}` 行。摘要绑定规范来源、默认分支和引用清单，采集时间单独记录。确认只推送这份快照，后续源端新提交留给下一次同步。
- 当前单次推送最多 4096 条引用、100 万个包内对象，单对象或差量重建结果上限 256 MiB，Git 会话最长 900 秒。已知超限在建仓前拒绝，不拆成多次可部分成功的推送。预览显示快照统计，服务端仍按实际包、展开预算、可用空间和仓库配额裁决。
- 扫描全历史可达对象。扫描不完整或 LFS 源对象无法核验时停止。Web 包含 P1 的 LFS 迁移，原 CLI 只迁 Git，详见[大文件说明](../lfs.md)。

## P0 执行与授权

沿用[架构约束](../architecture.md)。外部 Git 传输只在受信客户端发生。CLI 使用本机，Web 由部署方启用独立的 Rust 导入进程，作为受信客户端运行。两者共享导入逻辑。核心服务继续在空 PATH 下工作，Web BFF 不运行 Git，浏览器无需安装客户端。

| 组件 | 职责 | 持有的数据 |
| --- | --- | --- |
| Web BFF | 通过同源会话和 CSRF 检查发起预检、确认、查询、取消、重试。用固定 gRPC 方法核对本人身份和目标权限、建仓并申请短期授权 | 持久任务与个人凭证分表。Token 使用 AES-256-GCM 加密，绑定用户、服务、来源实例与凭证元数据。预检时经受限套接字交给导入进程，历史采集时由 BFF 读取 |
| 导入进程 | 迁移阶段与 BFF 通过权限受限的本地套接字通信。目标架构由 Rust 核心任务 RPC 调度，导入进程在独立工作目录中抓取、验证、推送，直接走 OpenGit 的 TLS Git 双向流 | 临时裸仓、已核验的 LFS 文件和内存中的本次凭据。无核心数据卷、OpenGit 完整个人令牌或 Web 会话密钥 |
| OpenGit 核心 | 保持 [opengit.v1.OpenGit](../../proto/opengit.proto) 为管理边界。复用建仓、Git、权限、配额、事件和审计，新增导入专用的短期授权与撤销 | 只接收目标、操作者、快照摘要与 Git 数据，不接收源端令牌或外部克隆地址 |

**实现契约**

- `og repo import` 增加可选的 `--dry-run`、`--state <file>`。预检返回清单摘要和限制，带同一状态文件执行时复核快照，变化须重新预检。沿用 [state.rs](../../crates/cli/src/state.rs) 的独占锁和原子替换，导入状态独立版本化。原有无状态命令、清单字段和输出保持兼容。
- Web 使用 `POST /api/imports` 启动预检，`GET /api/imports` 及 `GET /api/imports/{id}` 读取本人任务，`POST /api/imports/{id}/{confirm,cancel,retry}` 为三条固定操作。变更携带请求键和适用的任务版本，确认绑定预览摘要。创建返回任务 ID，进度由有界轮询读取。使用稳定错误码和双语提示，禁止返回原始 Git 诊断。仓库版本与大整数使用字符串，任务版本使用安全整数。
- BFF 在确认前复核实际会话、目标所有者和组织策略。先记录建仓意图与幂等键，再以 `internal=false`、`readme=false` 和选定分支调用 `CreateRepository`。把返回的不可变仓库 ID 与版本写入任务，按 ID 重读。名称检查只作提示，最终以建仓事务为准。
- 核心提供 `AuthorizeRepositoryImport`、`RevokeRepositoryImport` 和能力位。现有 `MintToken` 的代码写入范围无法约束到一次空仓写入。申请导入写权需完整个人身份、当前目标所有权和私有空仓。短期凭据绑定原凭证、操作者、任务、仓库 ID、版本、默认分支、已确认组织策略和有序引用清单摘要。仅放行该仓查询引用与一次受保护的首次写入，不能调用普通管理 RPC、普通推送或其他仓库。授权仅驻内存，服务重启或过期后须重新授权。结果未知时允许本人凭当前读权限重新申请仅核对引用的授权，核验过程不发放写权。旧版本关闭 Web 导入，现有 CLI 仍按原能力位工作。
- 在 [Git 入口](../../crates/core/src/transport.rs) 识别临时授权。核验只返回现有 Git 引用公告和符号 HEAD，禁止获取对象包。导入写入时在[发布事务](../../crates/core/src/git.rs) 内重新检查父凭证、权限、组织策略、有效期、撤销状态与实际新引用清单。推送必须携带 `opengit.import-empty=<version>` 和原子语义，所有旧 OID 为零，不允许覆盖、删除、附加选项或漏传。提交与撤销排序，写权单次消费，保留短期只读核验能力。审计只记操作者、目标、任务 ID、阶段与结果。
- 导入进程在预检和确认之间释放源凭据。Web 来源连接只允许用户凭证中保存的 HTTPS 实例。云端禁止访问本机、内网及元数据地址，自建 GitLab 仅允许用户保存的 HTTPS 实例，部署方管理相应的 DNS 和网络出口。校验解析结果与实际连接地址，禁止跨域重定向、任意代理、系统配置继承和 URL 重写。隔离源与目标凭证助手，令牌明文不写命令参数、URL、日志、任务记录、浏览器存储或报告。
- 每次操作由 BFF 从会话确定账号与上游实例，任务 ID 不授予访问权。仅本人可查询，恢复时重验目标权限。BFF 在退出、会话到期和取消时撤销授权。运行中的写授权不得超过会话有效期，失去会话联系的任务停止续期并转入失败或待核验。预检及传输配置并发、时限、磁盘与输出上限。Rust 核心已提供 Apalis 平台调度器和任务控制 RPC，目标架构按全局入队顺序调度可执行的导入，最多 2 个执行槽，排队与执行合计最多 18 项，另有 18 个全局预检名额。导入 handler 迁入完成前，Web 调度器仅作为兼容层保留。

## 快照、故障与恢复

Web 任务状态保存在 BFF 专用 SQLite 库，和核心格式 14 分离。记录账号、实例、任务版本、阶段、脱敏来源、目标、请求键、快照摘要与 LFS 清单、重试次数和错误码。私有项目路径与分支名仅任务所有者可读。执行前取得独占任务租约，过期执行者不可继续发布或写终态。快照待确认最多保留 30 分钟。完成或取消后清理临时仓，已离开队列且无租约的任务报告在 7 天后由后台清理。Web 启动时按原会话恢复排队任务，排队记录使用加密会话引用，离开队列时删除。缺失或过期的绑定需要本人重新授权重试。

正常路径为 `检查来源 → 等待确认 → 创建私有仓库 → 原子推送 → 回读核验 → 完成`。状态变更先落盘，外部传输期间不持有数据库事务。建仓与首次推送是两个独立操作，失败可能留下空仓。

| 观察到的情况 | 允许的动作 |
| --- | --- |
| 认证失败、抓取中断、快照过期 | 清理未完成的临时数据，私有源使用当前绑定的 Token，失效时先在个人凭证管理中替换。重新抓取后摘要变化则再确认，预检失败不建仓 |
| 双击确认、建仓响应丢失 | 同任务只允许一个执行者。同一令牌可用原键和原请求回读建仓结果，再按 ID 复查。换令牌且无可靠 ID 时标记待核对，禁止自动接管同名仓库 |
| 推送超时、响应丢失、进程重启或取消与提交并发 | 进入「待核验」。按目标 ID 读仓库和 Git 全部可见引用，单独核对默认分支与符号 HEAD。无权限或读取不完整时保留未知状态，禁止盲重试 |
| 引用名和 OID 全集一致、目标属性相符 | 记为 Git 已完成，断线重连不再推送。剩余已选阶段独立续跑 |
| 同 ID、同版本、同默认分支，仍是未归档、无转移的私有空仓 | 复核权限与策略并重新授权后，才允许从原快照重推。快照已清除时重抓并比对。服务端仍在写事务内检查空仓 |
| 目标改名、转移、归档、版本变化、出现额外引用或部分匹配 | 标记冲突，保留仓库。禁止强推、清空、自动删除或切换到同名仓库 |
| 取消或后续阶段失败 | 取消未提交步骤并释放临时资源，保留已落地内容。已提交的明确列为已完成，未完成部分列明重试入口，不显示整仓已回滚 |

## P1 大文件与 P2 协作历史

### P1 · Git LFS

依赖 P0 的来源策略、快照和任务恢复。按可达历史中的有效指针生成去重的 `(sha256, size)` 清单，覆盖旧提交、其他分支及标签。相同 OID 大小不一致时停止。建仓前检查来源下载能力和目标 HTTPS 配置，上传时由目标服务裁决配额。忽略仓库内指定的替代服务地址，单独校验平台返回的对象存储地址和临时下载授权，禁止向存储主机转发平台令牌。

预检阶段在隔离目录下载并逐个核验，列明对象数与总字节数，避免在源对象损坏时建立空仓。用户确认后先建仓，通过 [OpenGit LFS](../../crates/core/src/lfs.rs) 上传和回读，最后原子推送引用。Web 使用仅限清单内对象的短期 LFS 授权，重试按清单补齐。已登记但尚无引用的对象仍占配额，不能依赖 GC 自动回收。目标发生变化时止步并保留报告。

### P2 · 可选协作历史

在 Git 核验成功后独立执行，可直接用于不含 LFS 的仓库。BFF 用 Octokit 和 GitBeaker 请求各平台只读 API，需要用户事先授予必要读取范围。采集端记录平台实例、稳定项目 ID、路径、采集起止时间、过滤规则和分页进度。按 SDK 返回的分页信息构造同源请求，限流后按平台提示退避，保留批次边界。多页读取期间可能有变更，报告不能宣称跨服务一致快照。

| 数据 | GitHub | GitLab |
| --- | --- | --- |
| 项目标识 | 按 owner/repo 获取仓库 ID | 按编码后的完整群组路径取得项目 ID，支持子群组 |
| Issue 与变更请求 | Issues 中带 `pull_request` 的记录只作占位，按 PR 本身的 ID 创建一条历史 MR | 保留 Issue 和 MR 各自的 IID。按父项类型分来源，例如 `gl/instance/42/issues` 与 `gl/instance/42/mrs`，使 `#7` 与 `!7` 可并存 |
| 分类、评论、评审 | 先导标签与里程碑，再导父项、普通评论、已提交的 PR 评审 | 分类在项目级来源只导一次，普通 Notes 归到父项对应的来源。跳过系统事件，不根据当前批准状态推断历史评审 |
| 访问与遗漏 | 不导入未提交评审、附件或行内线程 | 排除机密 Issue 及其子记录、内部或机密备注、权限不明记录。跳过报告仅计数，不暴露标题与正文 |

- 沿用 [CLI 历史转换](../../crates/cli/src/history.rs) 的数据格式并复用 [ImportHistory](../../crates/core/src/history.rs)。先校验来源路径，再使用稳定来源键。已有 GitHub 离线映射需明确复用原 `source`，不得换键重复导入。保留[原有唯一约束](../../crates/core/src/history.sql)，评论和评审使用父项相同的来源与编号。
- Web 由 BFF 采集、规范化并 在用户有效会话下逐批调用 `ImportHistory`，每批复核完整个人身份和目标管理员权限。每批最多 100 条且编码后不超过 1 MiB，单批失败整批回滚。按来源、类型、外部 ID 和内容摘要去重，同 ID 内容变更报告冲突。按 `ListHistoryMappings` 续页核对，显示新增、重复、排除、回读数量和已处理页数。
- 保留外部作者、时间和正文原文，不自动绑定本地同名账号、授予角色、发送提及通知或改写编号。历史 MR 只读，审批不能放行本地合并。调整 [Web MR 详情](../../web/app/api/repos/%5Bowner%5D/%5Bname%5D/pulls/%5Bnumber%5D/route.ts)，即使历史 MR 状态为 open 也不查合并资格。补充无本地快照的评审分页读取，验证无对应分支时仍能查看。
- 原始记录仅驻留于当前批次，权限不确定时停止该范围。阶段失败保留已完成的 Git 和已提交批次，仅续传缺失部分。

## 实施单元与验收

| 顺序 | 交付物与依赖 | 可观察的通过条件 |
| --- | --- | --- |
| 1 | 从 [CLI](../../crates/cli/src/AGENTS.md) 提取共享导入逻辑，补快照、预检和状态文件 | 现有单仓、批量、镜像和导出回归通过。预检前后目标仓库数相同，选定快照可重现 |
| 2 | 在 [proto](../../proto/AGENTS.md)、[core](../../crates/core/src/AGENTS.md) 和 [remote](../../crates/remote/src/AGENTS.md) 增加限定授权，与单元 1 共用清单格式 | 在 SQLite 与 PostgreSQL 上验证有效期、撤权、重复提交、策略变化、越仓拒绝和旧客户端兼容，服务端空 PATH 通过 |
| 3 | 接入独立导入进程、[Web](../../web/AGENTS.md) 入口、双语状态、[镜像打包](../../packaging/AGENTS.md)与 [Compose 和 Helm](../../deploy/AGENTS.md) 开关，依赖 1、2 | 浏览器从粘贴 URL 到打开仓库，覆盖刷新、取消、重复点击、重启、凭证过期和无权用户，任务结束后核对临时资源释放 |
| 4 | P0 联调，补 [CLI](../cli.md)、[Web](../../web/README.md)、[部署](../deploy.md)、[兼容说明](../compatibility.md) 和对应目录地图 | 分平台保存脱敏核验报告。独立开关关闭后停止新任务，撤销未使用授权，已导入仓库可继续使用 |
| 5 | P1 与 P2 分别依赖 P0，独立验收 | 大文件覆盖缺失、损坏与重复上传。协作历史覆盖分页限流、重号、撤权和重复导入，原有离线格式保持可用 |

**分阶段必测场景**

- GitHub.com 与 GitLab.com 各覆盖公开、私有两类来源。自建 GitLab 覆盖子路径、非默认端口、私有 CA 和多级群组。使用已授权测试仓，分别验证个人和组织目标。无真实环境时登记缺口，模拟源只证明本地流程。
- 样本含非 main 默认分支、斜杠分支、合并提交、轻量与附注标签、notes、子模块、仅历史存在的 LFS 指针。对成功样本用独立客户端读取目标 HEAD 和 `git ls-remote --refs`，按三类前缀比较全部名称与 OID。再全新克隆、显式取回 notes 和所有标签，运行 `git fsck --full`，检查旧提交与源码。P0 将含历史 LFS 指针的样本单独作为阻断用例。仅在自有验收目标上追加一次正常提交验证后续写入。
- 空源、无有效 HEAD、SHA-256 源、超限引用或对象、凭证不足、策略拒绝、非允许来源、证书失败、磁盘不足分别有明确结果。对照 4096 与 4097 条引用的边界。检查日志、审计、浏览器缓存和报告无凭据。
- 并发抢名、建仓后有人推送、组织默认角色改变、推送前撤权、提交后丢响应、清理前重启分别注入故障。断言同一确认最多创建一个目标，重试不覆盖他人数据，失败项可定位，来源引用和设置无写入。
- P1 用隔离缓存回读每个 LFS 对象，验证旧标签与已删除文件。P2 核对 GitHub PR 不重复、GitLab 同项目 `#7` 与 `!7` 的评论各归原项、机密子记录不可见、历史 MR 无合并操作、同批重放新增为零。

**实施后的验证入口**

扩展 [客户端导入](../../tests/scenarios/client.rs)、[镜像](../../tests/scenarios/mirrors.rs)、[LFS](../../tests/scenarios/lfs.rs)、[协作历史](../../tests/scenarios/history.rs) 和 [Web 建仓验收](../../web/tests/repositories-live.spec.ts)。新增用例必须登记到 [PostgreSQL 清单](../../packaging/check-postgres.sh) 与 [Web 真实集成入口](../../web/scripts/test-integration.mjs) 的对应套件，核对发现数量和零跳过。

```sh
cargo test --locked --test journeys client::mirror_export_and_import -- --exact
cargo test --workspace --locked
sh packaging/check-postgres.sh --release
(cd web && npm run typecheck && npm run lint && npm run check:i18n && npm run build)
(cd web && npm run test:integration:local)
```

开关默认关闭。后续先验证核心兼容，再启用导入进程和 Web 入口。停用时先停止接单，核对正在提交的任务，清理凭据与临时目录，保留已写入数据。P0 按无核心数据库迁移设计，若后续需要持久化核心状态，按[迁移链](../../crates/core/src/migrations.rs)追加并验证备份恢复。将本地、CI、真实平台和部署证据分别登记到[验收记录](../validation.md)。上述场景为验收矩阵，未实测的环境不能计为通过。

## 平台依据

- GitHub [复制仓库与单独传输 LFS](https://docs.github.com/en/repositories/creating-and-managing-repositories/duplicating-a-repository)、[个人访问令牌](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)、[仓库](https://docs.github.com/en/rest/repos/repos)、[Issues 中的 PR 占位](https://docs.github.com/en/rest/issues/issues)及[评审](https://docs.github.com/en/rest/pulls/reviews)。
- GitLab [HTTPS 克隆](https://docs.gitlab.com/topics/git/clone/)、[个人访问令牌](https://docs.gitlab.com/user/profile/personal_access_tokens/)、[LFS](https://docs.gitlab.com/topics/git/lfs/)、[项目路径与 ID](https://docs.gitlab.com/api/projects/)、[Issue](https://docs.gitlab.com/api/issues/)、[MR](https://docs.gitlab.com/api/merge_requests/)及[备注可见性](https://docs.gitlab.com/api/notes/)。
