<!--
[INPUT]: opengit.v1 字段、授权实现和真实客户端验证。
[OUTPUT]: 1.1.0 使用语义与部署限制。
[POS]: 协议消费者的接入说明。协议字段以 proto 为准。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 1.1.0 接口约定

使用 [opengit.v1.OpenGit](../proto/opengit.proto)。共 69 个 RPC。保留 1.0 的 66 个 RPC 和原字段编号。Rust 客户端使用 opengit-proto 库中的 `api::open_git_client::OpenGitClient`。其他语言使用同一份 proto 生成。服务不需要外部身份系统或 GitHub 账号。

旧版 `odyssey.v1.Odyssey` 路径仍可使用。已生成的 1.0 客户端可继续调用原方法。新客户端使用 `opengit.proto` 或 `opengit.protoset`。旧远端 `odyssey://` 使用兼容入口。

- Health、Activate 和 AcceptInvite 无需令牌。其他调用携带 `authorization: Bearer <token>`。名称统一小写。repo 接受 owner/name 或稳定 ID。
- 普通个人令牌默认有效 90 天。MintToken 的 role 为 1 至 5。角色按读取、分流、写入、维护、管理递增。显式授权与团队授权取最高级，再与令牌范围求交。实例管理员不会自动获得私有仓库读取权。
- 使用 Invite 与 AcceptInvite 创建账号。先 SetMember 加入组织，再用 SetTeamMember 分配团队。团队名称随成员关系建立。SetCollaborator 授权用户或团队，角色 0 撤销。最后一名有效所有者不能退出。
- 仓库和工作项修改传入当前 version。更新只修改提供的 optional 字段。ListRepositories 使用末项 cursor，ListItems 使用末项 number。ListUsers 的 after 为偏移量。默认 50 条，上限 200 条。
- CreateRepository、CreateIssue、CreateMergeRequest、CreateRelease、Merge、Comment、CommitFile、ChangeRef 支持请求元数据 `idempotency-key`。同令牌和方法下同键重放须保持请求一致。令牌变更后先查状态再重试。
- Git Smart HTTP 使用 Basic，用户名为账号名，密码为访问令牌。令牌范围和角色上限仍生效。仅本机回环允许明文。HTTP 端口只提供 Git 引用公告、上传与接收。
- SSH 使用 git 用户。AddSshKey 传入 title、public_key。只接受 OpenSSH 格式的 Ed25519 公钥。ListSshKeys 查看自己的登记记录。DeleteSshKey 传入记录 id。三个操作均需不限仓库的完整个人令牌。
- 原生 Git 地址的路径使用 owner/name.git。每次 SSH 连接仅解析一次 git-upload-pack 或 git-receive-pack 请求。SSH 不提供终端、文件子系统或端口转发。
- 可选 gRPC Git 远端示例为 `opengit://host:50051/owner/name`。使用本机 helper 和 Git connect。支持 SHA-1 裸仓库。迁入时向空仓库推送本地分支和标签。不要向服务器传入凭证或本地路径作为远端地址。
- ReadCode 的 action 见协议注释。文件和差异最多返回 2 MiB，检查 truncated。Archive 返回 tar 字节流。CommitFile 更新或删除文件时提供当前分支提交号 expected。ChangeRef 使用完整引用名和预期旧值。
- Issue 与 MR 共用仓库内编号。ListItems 用 kind 区分 issue 和 mr。MR 仅支持同仓分支。评论 number 为 0 时须指定提交。评审绑定源提交。解决行内讨论时传入原评论 ID 和 resolve。
- SetRules 配置默认分支保护。审批、检查与未解决线程要求会自动启用必须经过 MR。外部 CI 使用服务令牌 Subscribe 订阅 push，以 ReportCheck 上报提交结果。检查名称采用 `令牌ID/检查名`。run 递增，旧结果不能覆盖新批次。合并时同时传入 MergeStatus 返回的 head 和 base。squash 可选择压缩合并。
- Release 先建草稿，Upload 首帧只发附件元数据和声明长度。后续帧最多 64 KiB。SHA-256 可由客户端声明并校验。UpdateRelease 发布时填写完整版本信息。已发布附件不可覆盖。GetRelease 省略 tag 取最新稳定版。删除发布保留 Git 标签。
- 订阅断流后带最后事件 ID 和 epoch 续读。代次改变后重新读取快照。Export 仅允许仓库管理员使用。按 JSON Lines 导出协作数据。代码和附件分别通过 Git 和 Download 迁出。

## Git 协议范围

CommitFile 新建普通文件时使用 100644。修改已有文件时保留执行位和符号链接类型。编辑符号链接只更新目标文本。该接口拒绝用文件覆盖目录或子模块。

- 三种入口共用 Git v0 与 SHA-1。支持普通克隆、拉取、推送、分支、轻量和附注标签、按深度浅克隆与补全历史。仅公告分支、标签和可解析的 HEAD。客户端请求 v2 时回退到 v0。
- 支持多引用推送。全部引用先过策略校验。未协商 atomic。磁盘错误可导致部分引用已写入。客户端收到失败后用 `git ls-remote` 核对服务端状态。暂不支持部分克隆过滤器、推送选项或 SHA-256 仓库。
- 推送最多 4096 条引用、100 万个包内对象。单个对象和差量重建结果上限 256 MiB。包长度受仓库配额限制。展开数据累计预算为配额的 16 倍。大流共享 8 个名额。单次 Git 会话最长 900 秒。
- 服务使用 libgit2 生成差异、行归属与合并结果。文本格式和冲突判定与其他 Git 实现存在差异。归档按原始树输出 tar，不执行外部过滤器或归档替换。

## 范围和限制

1. 单机单写，仅支持 Unix。服务托管代码，外部 CI 执行任务。无内置 Runner、跨仓 Fork、LFS、REST 或网页。
2. 部分集合一次返回整组结果。大型讨论、版本集合和检索仍受 gRPC 消息大小限制。单仓源码搜索遍历提交树，按字面文本匹配。全文索引覆盖工作项标题和正文。
3. 升级和备份采用停服流程。推送提交阶段和合并占用数据库写事务，重负载需关注等待。引用异常时先保留数据，排查 pending，不能直接删日志。备份和磁盘加密由部署环境提供。
4. 升级到 1.1.0 时先备份。数据库迁移到版本 3 后旧程序拒绝启动。检查通过的本机和容器环境不能替代生产环境演练。
