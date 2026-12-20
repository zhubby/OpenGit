<!--
[INPUT]: 已授权首批第 1、2、3 项、现有领域 RPC、真实 TLS 套件与默认集群。
[OUTPUT]: 仓库和 Issue、MR/Review、组织权限及 Release 读取下载的实施范围与验收依据。
[POS]: 本批协作工作流交付记录，第 4、5 项不实施。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# Web 真实协作工作流

## 范围

用户授权本批第 1、2、3 项全部实施，测试后提交、推送并部署既有 `codehub-release/opengit`。自动备份和监控运维、注册策略、强制改密、账户恢复及 PAT/SSH 管理不在本批范围。部署保护仅保存本次升级的恢复资料，不新增持续运维能力。

| 领域 | 已实现 | 可观察验收 |
| --- | --- | --- |
| 仓库 | 个人或有权限组织建仓、空仓、README、带版本的描述与默认分支及内部可见性设置 | 新建回读、冲突拒绝、外人隐藏、中文 320px、201 条仓库和 Issue 续读 |
| Issue | 新建、编辑、关闭重开、标签里程碑、多人指派、冲突保稿、创建与评论幂等 | read/triage/write 权限、刷新回读、同键重试、201 条评论续读和 SSE |
| MR/Review | 同仓及私有 Fork、创建、快照 diff 与历史、评审、行内回复和解决、可信检查、合并预览与确认合并 | 精确源与目标提交、过期批准失效、草稿与角色拒绝、保护规则、超 4 MiB 历史续读 |
| 组织权限 | 新建组织、成员、团队、继承、默认角色、协作者与引用规则 | 继承循环拒绝、最后 owner 保护、triage/maintain、现有会话撤权 |
| Release | 真实列表、详情、草稿门禁、附件下载 | 中文及 slash 路由、安全文件名、SHA-256 与逐字节下载、外人拒绝 |

Release 发布和附件上传继续使用现有 CLI。Web 发布与上传界面留后续。

## 边界与契约

- 新增兼容 `ListCommentPage`，保留旧 `ListComments`。每页复核仓库读取权限，默认 50、最多 200 条，protobuf 编码预算 3 MiB。`latest=true` 要求 `after=0`，返回最新有界页并按 ID 升序。
- Issue 和 MR 首屏显示首批和最新评论，中间未加载部分有明确提示与续页入口，SSE 刷新保留草稿和已加载页。Issue 时间线当前读取最早 200 条，满页时提示可能不完整。
- 仓库及 Issue 持续追页，int64 ID 与版本保持字符串。未知星标、更新时间和评论数量不填伪统计。工作区跨仓读取限制并发，仓库列表仅在当前 React 请求去重。
- BFF 只提供固定领域方法，写入要求同源 CSRF、显式字段和有界 JSON，服务端执行最终授权。无通用 RPC 转发或隐含重试。
- Release 附件下载上限 1 GiB，执行背压、取消和长度摘要校验，末块在上游正常结束与完整校验后交付。
- 本批无数据库迁移，数据格式保持 14。部署必须同时更新后端和 Web，以提供新增 RPC。

## 验证与部署

完整真实入口为 `cd web && npm run test:integration:local`，十二套至少 94 项，要求发现的全部用例通过、零跳过、零 unexpected 和零 flaky。常规 fixture 中 live opt-in 跳过不作为真实证据。

另执行 Rust 全工作区测试、严格 Clippy、格式检查、Web 类型与 Lint、双语词典、生产构建、fixture、九类探针故障、多引擎字体和 CI 双架构及 PostgreSQL。

常驻部署使用已确认 API `10.169.1.237:6443`、`codehub-release` context、既有 `opengit` namespace 和 NodePort，保留 PVC、Secret、SSH 身份及原数据。入口为 `https://macbook-pro.civet-beta.ts.net:9451`。`test-workflows-cluster.mjs` 仅创建自有临时普通账号、组织和仓库，验收真实业务及中英双语三视口，再撤令牌、禁用账号、删除组织并软删仓库。软删数据保留至少七天，原资源身份需升级前后回读一致。

本次最终通过数、提交、镜像与集群实测证据在完成后登记至 [验收记录](../validation.md) 和 [集群指南](../cluster.md)。测试与构建完成不能单独代表集群验收。实体手机、另一台 Tailnet 设备、长时压力与多副本 HA 不属于本次自动化验证结论。

## 已完成的交付

第 1、2、3 项已实现并提交，功能提交 686ed28，CI helper 修正 ed07b44，通知初始化测试修正 650f48d。完整 CI 与本地真实 TLS 均为 94 项全通过、零跳过。默认集群已更新固定镜像，后端 revision 6、Web revision 8、格式 14，实际 HTTPS 入口 13 组协作、6 组 Admin、原 P0 九项及 64 项数据和资源保留检查通过。集群脚本页面更新等待修正为 4724578，在线复验通过。最终证据与清理、恢复和性能限制已登记至[验收记录](../validation.md)和[集群指南](../cluster.md)。第 4、5 项保持未实施。
