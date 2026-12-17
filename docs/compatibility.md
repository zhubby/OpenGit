<!--
[INPUT]: odyssey.v1 字段、授权实现和真实客户端验证。
[OUTPUT]: 1.0 使用语义与部署限制。
[POS]: 协议消费者的接入说明。协议字段以 proto 为准。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 1.0 接口约定

使用 [odyssey.v1.Odyssey](../proto/odyssey.proto)。共 66 个 RPC。Rust 客户端使用库中的 `api::odyssey_client::OdysseyClient`。其他语言使用同一份 proto 生成。服务不需要外部身份系统或 GitHub 账号。

- Health、Activate 和 AcceptInvite 无需令牌。其他调用携带 `authorization: Bearer <token>`。名称统一小写。repo 接受 owner/name 或稳定 ID。
- 普通个人令牌默认有效 90 天。MintToken 的 role 为 1 至 5。角色按读取、分流、写入、维护、管理递增。显式授权与团队授权取最高级，再与令牌范围求交。实例管理员不会自动获得私有仓库读取权。
- 使用 Invite 与 AcceptInvite 创建账号。先 SetMember 加入组织，再用 SetTeamMember 分配团队。团队名称随成员关系建立。SetCollaborator 授权用户或团队，角色 0 撤销。最后一名有效所有者不能退出。
- 仓库和工作项修改传入当前 version。更新只修改提供的 optional 字段。ListRepositories 使用末项 cursor，ListItems 使用末项 number。ListUsers 的 after 为偏移量。默认 50 条，上限 200 条。
- CreateRepository、CreateIssue、CreateMergeRequest、CreateRelease、Merge、Comment、CommitFile、ChangeRef 支持请求元数据 `idempotency-key`。同令牌和方法下同键重放须保持请求一致。令牌变更后先查状态再重试。
- Git 远端示例为 `odyssey://host:50051/owner/name`。使用本机 helper 和 Git connect。支持 SHA-1 裸仓库。迁入时向空仓库推送本地分支和标签。不要向服务器传入凭证或本地路径作为远端地址。
- ReadCode 的 action 见协议注释。文件和差异最多返回 2 MiB，检查 truncated。Archive 返回 tar 字节流。CommitFile 更新或删除文件时提供当前分支提交号 expected。ChangeRef 使用完整引用名和预期旧值。
- Issue 与 MR 共用仓库内编号。ListItems 用 kind 区分 issue 和 mr。MR 仅支持同仓分支。评论 number 为 0 时须指定提交。评审绑定源提交。解决行内讨论时传入原评论 ID 和 resolve。
- SetRules 配置默认分支保护。审批、检查与未解决线程要求会自动启用必须经过 MR。外部 CI 使用服务令牌 Subscribe 订阅 push，以 ReportCheck 上报提交结果。检查名称采用 `令牌ID/检查名`。run 递增，旧结果不能覆盖新批次。合并时同时传入 MergeStatus 返回的 head 和 base。squash 可选择压缩合并。
- Release 先建草稿，Upload 首帧只发附件元数据和声明长度。后续帧最多 64 KiB。SHA-256 可由客户端声明并校验。UpdateRelease 发布时填写完整版本信息。已发布附件不可覆盖。GetRelease 省略 tag 取最新稳定版。删除发布保留 Git 标签。
- 订阅断流后带最后事件 ID 和 epoch 续读。代次改变后重新读取快照。Export 仅允许仓库管理员使用。按 JSON Lines 导出协作数据。代码和附件分别通过 Git 和 Download 迁出。

## 范围和限制

1. 单机单写，仅支持 Unix。服务托管代码，外部 CI 执行任务。无内置 Runner、跨仓 Fork、LFS、SSH、Smart HTTP、REST 或网页。
2. 部分集合一次返回整组结果。大型讨论、版本集合和检索仍受 gRPC 消息大小限制。单仓源码搜索使用 Git。全文索引覆盖工作项标题和正文。
3. 升级和备份采用停服流程。大型 Git 写入和合并占用数据库写事务，重负载需关注等待。引用异常时先保留数据，排查 pending，不能直接删日志。备份和磁盘加密由部署环境提供。
4. 1.0 只有当前协议版本。没有往期发布客户端可做跨版本验收。检查通过的本机和容器环境不能替代生产环境演练。
