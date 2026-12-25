<!--
[INPUT]: 现有 OpenGit 代码检索、顶栏资源筛选、Issue 全文表、平台任务控制面和 Web BFF。
[OUTPUT]: 搜索 P0 至 P3 的实施计划、接口边界、技术选型与验收记录。
[POS]: 覆盖统一资源和符号检索，保留既有 SearchCode 和保存查询契约。
[PROTOCOL]: Update this header, then check AGENTS.md
-->

# 搜索重构实施计划

## 目标

将当前分散的顶栏资源筛选、代码搜索和 Issue FTS 逐步收敛到统一的搜索契约。P0 先交付稳定的代码搜索续读、统一结果模型的基础 RPC、真实顶栏搜索入口和可观测的索引任务骨架。Git 对象仍是代码内容事实来源，索引只用于缩小候选范围，所有结果继续按当前会话复核权限。

## 重构前基线

- `crates/core/src/discovery.rs` 每次请求扫描 Git 树，使用内存目录快照和 blob trigram 过滤器。
- 现有 `CodeSearch.after` 是全局数字偏移，分支头、仓库可见集合和权限变化会让跨页结果漂移。
- `proto/discovery.proto` 只定义代码检索、保存查询、版本比较和发布来源，没有统一资源结果模型。
- `web/app/api/search/route.ts` 和 `web/components/code-search.tsx` 只覆盖代码搜索。
- `web/components/command-bar.tsx` 在真实模式主要做本地仓库筛选，尚未统一查询 Issue、MR 和 Release。
- SQLite 的 Issue FTS5 与 PostgreSQL 的同名表能力不对称。P0 不引入外部搜索服务，也不把 PostgreSQL 普通表误称为全文索引。

## P0 范围

### 1. 统一协议基础

在 `discovery.proto` 增加版本化统一搜索请求和结果类型，至少表达以下范围。

- `repository`
- `code`
- `issue`
- `merge_request`
- `release`

统一结果携带类型、稳定对象标识、仓库、标题或摘要、路径与行信息、深链所需字段，以及 `partial` 和 `index_lag` 状态。新增 RPC 只承诺 P0 已实现的资源，未接入索引的类型必须返回空结果或明确的能力状态，不能用客户端猜测补齐。

保留 `SearchCode`、`SearchResults`、`SaveSearch` 和相关 CLI 语义，旧客户端继续可用。新协议不得把 Bearer token 或内部对象库路径暴露给 Web。

### 2. 稳定代码搜索续读

固定 `revision` 时，服务端为请求解析并锁定提交 OID，续读游标绑定查询、仓库集合、提交 OID 和排序口径。游标使用不透明字符串，至少能检测伪造、查询变更、提交变更和过期。

权限变化仍在每次请求复核。游标失效返回明确的 `OUT_OF_RANGE` 或等价错误。旧数字 `after` 继续作为兼容输入，新的响应优先返回不透明游标。

### 3. 索引任务骨架

注册 `search.index` 平台任务策略，定义并发、租约、重试和权限。Rust worker 能领取、执行并完成该任务，至少记录仓库、提交和索引状态。P0 不宣称已经建立持久全文代码索引，也不移除旧扫描降级路径。

后续阶段再增加 `search_documents`、`search_blobs`、`search_paths` 和重建命令。索引任务失败必须可观测、可重试，不能影响 Git 写入和权限判断。

### 4. 真实 Web 搜索入口

- `/api/search` 支持统一搜索参数并保留旧代码搜索参数。
- 顶栏 CommandBar 真实模式调用同源 BFF，显示仓库、代码、Issue、MR、Release 分组和可访问深链。
- 搜索页把查询和筛选条件写入 URL，支持刷新和分享。
- 新请求取消旧请求，旧响应不能覆盖新查询。
- 续读使用不透明字符串游标，fixture 和 remote 返回同一 JSON 结构。

## 非目标

- P0 不实现语义搜索、符号索引、AI 摘要、外部 Elasticsearch/OpenSearch 或跨实例搜索。
- P0 不改变 Git 权限模型、路径规则或仓库可见性语义。
- P0 不把 Issue、MR、Wiki、片段和 Release 的全文索引一次性全部实现。资源适配按已有 RPC 能力逐步接入。
- P0 不修改与搜索无关的个人主页工作台改动。

## 实施顺序

1. 冻结协议和游标错误语义，补 Rust 场景测试。
2. 注册 `search.index` 任务并接入统一 worker 生命周期。
3. 更新 Web gRPC 白名单、BFF 投影和 fixture 适配。
4. 接入 CommandBar、搜索页 URL 状态和请求竞态保护。
5. 执行 Rust、Web 类型检查、搜索场景和浏览器回归。
6. 回读 `git status`，确认主页改动仍未被搜索改动吸收。

## 验收矩阵

### 契约与兼容

- 旧 `SearchCode`、保存查询和 `og search` 场景保持通过。
- 新统一 RPC 的未知范围、非法查询、越权仓库和无效游标返回明确错误。
- 生成的 Protobuf 描述可被 Web 动态 gRPC 客户端加载。

### 正确性与权限

- 固定提交下连续分页无重复、无跳过，伪造或跨查询游标被拒绝。
- 分支更新后旧游标失效并要求重新搜索。
- 撤权后新请求不返回旧仓库内容，保存查询仍只保留条件。
- 二进制、非 UTF-8、超大文件和扫描预算耗尽继续返回正确的 `incomplete` 或 `partial` 状态。

### Web 交互

- 顶栏能进入仓库、代码、Issue、MR 和 Release 结果。
- 搜索页刷新后保留查询、筛选和游标状态。
- 快速连续输入只显示最后一次请求结果，取消请求不产生错误提示。
- 中英文、桌面、窄屏、空结果、上游错误和 fixture/remote 两种模式均有回归。

### 任务与运行

- `search.index` 任务可提交、领取、续租、完成、失败重试和取消。
- 服务重启后任务租约按现有平台任务规则恢复。
- 索引未就绪时查询仍能走旧扫描并明确返回索引延迟状态。

## 分阶段实施

- P1 使用仓库写入事件按提交增量构建持久索引，并提供索引健康和重建命令。
- P1 接入 Issue、MR、Release、Wiki、片段的规范化文档索引。
- P2 增加相关性排序、字段权重、查询语法和保存查询 UI。
- P3 评估符号搜索、语义搜索和外部索引服务，先实现本地符号检索。

## P2-1a 相关性排序首切片

2026-12-25 已完成统一资源搜索的相关性评分和稳定排序首切片。该切片保持现有权限复核、持久索引回退和不透明游标契约，未扩展协议字段。

- repository、Issue、MR、Release、Wiki 和共享片段统一使用标题精确匹配、标题前缀匹配、标题包含匹配、标识/路径匹配、摘要和正文匹配的固定权重。结果返回 `SearchResource.score`，分数按降序排列。
- 远端 Rust 查询和 Web fixture 使用相同的权重常量和稳定 tie-break。稳定键按类型、仓库、路径、数字编号、对象标识和标题排序，避免同分结果因数据库顺序或进程顺序发生漂移。
- 代码结果继续沿用现有路径和行号分页顺序，返回同一评分投影。统一资源查询在元数据结果耗尽后再消费代码偏移，保持既有跨仓游标语义。
- Web BFF 透传有限的非负分数，fixture 模式与远端结果使用相同的资源标题、摘要和深链投影。Issue、MR 和 Release fixture 改为使用实际正文和标签字段计算匹配。
- 核心回归覆盖标题权重高于正文和同分稳定排序。Web API 回归覆盖分数存在、非负和页内降序。

本切片不包含可配置字段权重、分面筛选或语义检索。当前代码结果保持路径/行号顺序，尚未进行全量代码命中集合的全局相关性重排。真实集群中的长时索引延迟、故障恢复和多仓权限验收仍待部署环境执行。

## P2-1b 查询语法、保存查询和 Web 用户路径

2026-12-25 已完成 P2 搜索功能的本地交付闭环。

- 查询解析器支持空格分词、双引号短语和 `-term` 排除词。Rust、Web BFF 和 fixture 对必选词、排除词、未闭合引号及仅排除词使用一致的校验和匹配语义。简单代码查询继续保持原有区分大小写的字面量匹配。
- 相关性评分对多词查询按每个必选词累加字段权重，远端 Rust 与 Web fixture 采用相同权重和稳定 tie-break。排除词只参与过滤，不增加分数。
- `SavedSearch` 增加可选 `resources` 条件并保留旧 `CodeSearch` 编码，新增 `RunSavedResourcesSearch` RPC。保存时规范化仓库 ID、资源类型、revision 和 path，执行时重新校验当前权限和索引新鲜度。
- `og search save-resources` 与 `og search rerun-resources` 提供统一资源保存和重跑。Web `/search` 提供资源类型筛选、语法帮助、查询保存、列表、运行和删除，并保留代码搜索的源码行链接、竞态取消和不透明游标续读。
- Web BFF 新增 `/api/search/saved`、`/api/search/saved/:name` 和 `/api/search/saved/:name/run`。真实模式调用固定保存查询 RPC，写操作执行同源 CSRF 校验。fixture 模式使用进程内隔离存储，仅供原型和浏览器回归，不宣称跨重启持久化。
- 旧 Issue/MR 实时回退达到 200 条边界时返回 `partial=true`，避免静默漏结果。持久索引就绪时读取完整规范化文档，仍实时复核协作表、Wiki、共享片段和权限。

## P2 完成状态与验收

P2 的相关性排序、查询语法、统一资源保存查询和 Web 用户路径已完成本地实现与回归。已通过以下检查。

- `cargo fmt --all -- --check`
- `cargo test --workspace`，113 项通过、1 项忽略
- `bash sdk/go/generate.sh --check`
- `cd web && npm run typecheck`
- `cd web && npm run lint`
- `cd web && npm run build`
- `OPENGIT_TEST_URL=http://127.0.0.1:3110 npx playwright test tests/api.spec.ts --project=desktop --workers=1`，10 项通过
- `git diff --check`

未覆盖项仍需部署环境验证。包括真实集群中的长时索引延迟、worker 故障恢复、跨仓权限矩阵、PostgreSQL 运行实例、真实浏览器多视口完整搜索路径和跨重启保存查询。fixture 保存查询存储是进程内测试替身，不能替代远端数据库持久化验收。

## P3 符号搜索与后端评估

2026-12-25 的决定是先支持定位声明。按名称找函数、类型和常量可以复用现有内容索引、权限和后台任务，无需向其他服务传输源码。自然语言检索和独立索引集群保留为后续实验选项。本次没有接入模型、向量库、Elasticsearch 或 OpenSearch。

### 已实现的符号检索

- 数据库[格式 26](../database.md#升级当前实例)追加符号表。主键为仓库、提交、路径和行号。文档和符号在同一次构建中更新，单独记录符号是否就绪、是否有遗漏。旧版文档索引升级后仍可用。管理员可用 `og search index status --json` 查看覆盖情况。
- `search.index` 按 blob ID 和语言复用同仓旧提交的声明，改后缀时重新判断语言。支持 10 种语言的常见单行声明。提取采用启发式规则，复杂多行声明和宏展开可能漏检。后续可用标注样本评估各语言的误报和漏报，再判断是否引入语法树。
- [SearchSymbols](../discovery.md#检索符号声明) 通过 gRPC、Go SDK、`og search symbols` 和 Web 提供名称子串、精确名称、声明类型、语言、仓库、版本及路径筛选。符号模式与资源筛选互斥，暂不保存为资源查询。结果链接固定到提交和声明行。
- 每页按当前用户复核仓库、路径和可达提交，过滤后分页。签名游标绑定查询条件、授权范围、提交和已读声明的顺序摘要。索引就绪时，只要已读结果一致就能从 Git 扫描切换到索引继续翻页。索引未就绪或请求历史提交时回退 Git。分别用 `index_lag`、`partial` 和 `truncated` 表示需回退、覆盖不完整和仍可翻页。

### 语义检索的准入条件

目前缺少能衡量自然语言检索收益的标注集，也没有为向量计算和模型升级确定资源预算。若用户经常用业务描述查找未知标识符，先用授权的公开或合成仓库建立中英文样本，分别标注概念查询、精确标识符和无匹配问题的预期结果。在相同提交和授权范围下，对比现有关键词与符号结果和本地模型混合检索的前十条召回率、首条正确结果排名、P95 延迟、峰值内存、向量存储量和重建时长。

只有概念查询收益可复现、精确查询无回退、资源开销可接受且撤权测试零泄露时，再考虑可选接入。模型版本和切分规则需随索引记录，变更后重建。私有代码、查询和向量沿用仓库的访问及删除约束。未经单独授权不向第三方发送内容。模型不可用或向量过期时保留本地检索，并标明降级。

### 外部索引服务的准入条件

当前两种数据库已支持持久检索。独立服务会增加部署、凭证管理、双写延迟和灾备成本。先在代表性多仓负载下记录查询尾延迟、写入到可检索的时间、任务积压、索引占用和恢复时长。若本地查询优化后仍无法达到实例目标，再用同一数据和并发量对比外部服务，并计入副本和运维成本。

试验时只允许外部服务返回候选标识，OpenGit 负责核对当前版本、仓库和路径权限，再生成摘要与链接。撤权、删除、仓库转移和回滚要覆盖副本与缓存清理，限定日志留存，禁止记录令牌和未授权片段。超时、版本落后或中断时回退本地查询，验证重放和全量重建后再恢复流量。以上为候选方案，尚未进行性能对比或线上接入。

### 本地验收

- Rust 工作区测试覆盖符号提取、签名游标、路径编码和既有功能。SQLite 与隔离 PostgreSQL 17 各通过三项真实进程场景，覆盖 CLI 重建、增量改名、历史提交、分页、令牌范围与撤权、模拟格式 25 升级、跨索引构建续页和重启后回读。两种跨库方向的快照和单仓恢复另做回归。
- Go SDK 重新生成并通过一致性检查和模块测试。Web 通过类型、lint、双语资源检查和生产构建。Playwright 在桌面、390 px 和 320 px 上运行 API 与符号样例测试，共 45 项通过。
- 本地隔离 TLS 服务通过一项桌面浏览器专项验收。真实 Git 推送后验证私有仓库隔离与分页，分支前移后从原结果打开并刷新带空格和井号的文件，仍定位原提交的声明行和历史。
- 尚未在常驻集群验证大仓库持续负载、任务故障恢复和生产权限矩阵。本轮未运行全部 Web 实例验收套件。

## P1 实施记录

2026-12-25 已开始并完成持久化索引与增量构建的首个闭环。

- 数据库格式 24 追加 `search_index_revisions` 和 `search_documents`，SQLite 与 PostgreSQL 共用迁移脚本。
- 默认分支引用成功更新后，在同一事务内提交按仓库和 revision 幂等的 `search.index` 任务。worker 按租约、重试和 fencing 规则执行构建。
- 构建器写入 repository、code、issue、merge_request 和 release 文档。新 revision 会按 blob OID 复用上一已完成 revision 的逐行 code 文档，未变化文件不会重新解析。
- 代码查询优先读状态为 ready 的持久索引。索引缺失、构建中或仓库启用路径规则时回退旧 Git 扫描，并继续执行当前会话和路径权限复核。
- 迁移场景已覆盖格式 5、7、13 回滚重试并验证格式 24，核心 36 项单元测试通过。

当前 P1 已覆盖跨仓统一资源直接读索引，集群长时压力验证仍待部署条件具备后执行。

### P1 索引管理 API 与全量重建 CLI

2026-12-25 已完成持久索引管理闭环。

- 新增管理员专用 `GetSearchIndexStatus`，按仓库返回当前默认分支 revision、索引状态、文档数量、更新时间、错误摘要和最近任务 ID，支持按 rowid 分页。
- 新增管理员专用 `RebuildSearchIndex`，支持单仓或全量提交默认分支的 `search.index` 任务，任务继续复用平台任务租约、重试和 fencing。
- 状态在索引 revision 落后默认分支时标记为 `stale`，缺少索引时标记为 `missing`，避免把旧索引误报为 ready。
- `og search index status` 提供文本和 JSON 状态查看，`og search index rebuild --repo ...` 或 `--all` 提交任务，`--wait` 轮询任务完成并在失败或取消时返回非零退出码。
- 仅完整实例管理员令牌可访问管理 API，重建跳过已删除仓库。

### P1 跨仓统一资源直接读索引

2026-12-25 已完成跨仓统一资源查询的持久索引接入。

- `SearchResources` 对每个当前可见仓库解析默认分支 revision。只有 revision 与已完成的 `search_index_revisions` 一致时才直接读取持久文档。
- repository、issue、merge_request 和 release 结果从 `search_documents` 读取，之后重新核对当前仓库摘要、Issue/MR 标题正文、Release 标签名称正文和草稿可见性。metadata 发生变化而 Git revision 未变化时，索引被视为滞后并回退实时读取。
- code 结果在无路径规则的仓库中直接使用持久逐行文档，并按仓库统计匹配总数来消费跨仓 offset。存在路径规则时继续逐条检查当前规则并走旧 Git 扫描。
- 缺失、构建中、失败、旧 revision 或元数据校验不一致的仓库只回退该仓库的旧路径，响应的 `index_lag` 标记索引覆盖不完整。权限判断始终基于当前会话，索引不承担授权职责。
- 回归测试覆盖持久 code 查询的字面量和路径语义、匹配总数、metadata 直接命中，以及当前协作表变化后的安全回退。

### P1 Wiki 和共享片段持久化索引

2026-12-25 已完成 Wiki 和仓库共享代码片段的持久化索引接入。

- 格式 25 以追加迁移重建 `search_documents`，保留已有文档并把 `wiki`、`snippet` 纳入 `kind` 约束。SQLite 与 PostgreSQL 使用同一迁移脚本，失败仍在迁移事务内回滚。
- 构建器只索引每个 Wiki 路径未删除的当前修订，只索引 `snippets.repo IS NOT NULL` 的当前版本。个人私有片段不会写入跨仓索引。
- Wiki 写入、恢复、删除以及共享片段创建、更新、删除在原有写事务中按当前默认分支 revision 和仓库事件 ID 幂等排队 `search.index`。事件 ID 让与运行中构建并行的新写入不会被合并丢失。空仓库没有 revision 时等待首个 Git push。
- `SearchResources` 接受 `wiki` 和 `snippet` 类型。持久命中在返回前重新核对 Wiki 路径、版本、标题、正文和片段 ID、版本、标题、文件名与文件内容。校验失败、索引未就绪或索引落后时只对当前仓库回退实时读取并设置 `index_lag`。
- Wiki 结果保留页面路径和版本，片段结果保留共享片段 ID 和版本，并生成仓库范围的稳定深链。Web BFF 同步放行和投影这两种结果类型，个人私有数据仍不进入统一搜索。
- 新增核心回归覆盖 Wiki 和共享片段索引命中、删除状态过滤、内容变化后的回退和个人片段隔离。真实集群上的任务延迟、故障恢复和多仓权限验收仍待部署环境执行。

## P0 实施记录

2026-12-24 已完成 P0 垂直切片。协议、Rust 核心、Go SDK 和 Web 入口分为独立改动，当前工作区已有个人主页和布局相关未提交改动，搜索实现未修改这些文件。

已交付内容如下。

- `CodeSearch` 增加版本化不透明游标，固定 revision 时指纹绑定解析后的提交 OID、查询、仓库范围和路径，旧 `after` 保持兼容。
- 新增 `SearchResources` RPC，统一返回 repository、code、issue、merge_request 和 release，兼容旧输入 `mr` 并规范输出为 `merge_request`。
- 统一资源结果带有深链字段、`partial` 和 `index_lag` 状态，游标在每页重新校验可见仓库和权限。
- 注册 `search.index` 平台任务策略并接入 Rust worker 的领取、执行、完成和失败路径。P0 仍以请求时 Git 扫描作为正确性回退，没有虚报持久全文索引已经完成。
- `/api/search`、CommandBar 和代码搜索页已接入统一结果、真实上游 RPC、fixture 投影、URL 筛选状态、防抖取消和竞态保护。
- Go SDK 已由 `sdk/go/generate.sh` 重新生成，包含新消息、RPC 和 `index_lag` 字段。

验证证据如下。

- `cargo fmt --all -- --check`
- `cargo check -p opengit-core`
- `cargo test -p opengit-core discovery::tests --lib`，3 项通过
- `cargo test -p opengit-core platform_task_policy --lib`，2 项通过
- `bash sdk/go/generate.sh --check`
- `cd web && npm run typecheck`
- `cd web && npm run lint`
- `OPENGIT_TEST_URL=http://127.0.0.1:3110 npx playwright test tests/api.spec.ts --project=desktop --workers=1`，8 项通过
- `git diff --check`

未覆盖项和边界如下。

- 本轮没有提交、推送或部署，等待后续明确授权。
- 统一资源查询目前复用现有 Issue、MR 和 Release 读取接口，P1 才建设持久规范化索引和增量写入。
- 全量集群、跨实例、真实外部账号和物理设备验收不属于本轮本地 P0 验证。
- 首次 Playwright 直接启动因本机 `127.0.0.1:3110` 已有服务而被 runner 拒绝，随后通过 `OPENGIT_TEST_URL` 复用该服务完成同一 API 测试集，未停止或修改该进程。
