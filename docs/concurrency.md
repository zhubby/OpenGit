<!--
[INPUT]: PostgreSQL 独立数据库、SQLite 数据目录、Git 会话与单仓 RPC。
[OUTPUT]: 连接复用、跨仓写入范围、内置任务、导入进度鉴权、外部导入心跳与搜索索引事务、权限复核、事务顺序和锁等待诊断。
[POS]: 单实例运维与开发指南。数据库格式 12 的合并队列退避迁移另见数据库说明。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# PostgreSQL 按仓写入

同一实例中，左仓库长时间计算文件变更时，右仓库可以创建 Issue 或提交文件。相同仓库仍顺序写入。SQLite 仍使用单写者事务。普通写请求先在实例内按顺序等待，最多等 5 秒取得写入名额。独立维护和备份仍由数据库写事务协调。只读请求无需取得写入名额。服务保留一条不持有事务的 SQLite 连接，减少最后一个请求退出时重复清理和重建 WAL 的开销。两种数据库都要求单个 OpenGit 实例独占对应的数据卷。

## 连接复用与故障恢复

每个实例最多同时执行 32 个受调度的数据库事务，另可缓存最多 4 条已提交事务的空闲连接。SQLite 还保留上文的 WAL 连接。独立维护工具、备份和数据库自身的文件描述符另计。不要把空闲缓存上限当作数据库总连接上限。事务失败时丢弃连接。客户端断开后，已经进入阻塞线程的事务可能继续提交，重试写入前应核对回执和业务结果。

导入进度轮询需要同时检查账号资料和偏好。仅查询资料时，`Profile` 的 `display` 为空且未携带非空幂等键，使用只读事务，不等待 Git 发布或 SQLite 写入。设置显示名称仍使用写事务。该方法仍拒绝非空幂等键。只读查询仍检查身份、权限和请求限频，与其他只读事务一样不会更新令牌的最后使用时间。

`Profile` 只读请求、`GetUserPreferences`、`GetRepository`、`GetPreference`、`ListOrganizations`、`ListMembers` 和 `Health` 共用一个短查询队列。每实例最多同时运行 16 个，另有 128 个等待位置，最多等待 1 秒。排队时不占上述 32 个事务名额。队满、等待超时或获准后没有空闲事务名额时仍会返回 `RESOURCE_EXHAUSTED`。该限制为其他操作留出空间，不保证数据库或网络故障时请求成功。

PostgreSQL 在取用连接时检查当前连接配置和卷标记。运行中缺少 `postgres.id` 或其内容与库内记录不符时拒绝请求。查询卷标记的客户端等待上限为 5 秒。复用探活失败时只在开始业务事务前尝试新建一次连接，重新验证卷标记，不重放业务事务。该超时仅针对单次卷标记查询。连接复用减少了重复建立会话的开销，也会保留少量空闲会话和文件描述符，实测见[负载指南](load.md)。

## 哪些操作可以并行

| 操作 | PostgreSQL 的行为 |
|---|---|
| CommitFile、CommitFiles、ApplyCommit、ChangeRef | 以不可变仓库 ID 串行化操作，重新检查期望提交和分支规则 |
| CreateIssue、UpdateItem、SetAssignees、Comment、PutLabel、PutMilestone | 同仓编号和版本检查互斥，其他仓库可以并行 |
| Review、ReportCheck | 按仓复核评审版本、签发人、检查批次与状态 |
| Git 传输 | 登记会话和最终发布分别持有仓库锁。接收 pack 期间沿用进程内写会话保护，定期在短只读事务中复核权限。发布时按事务读取一次适用的写入规则，遍历各引用的提交历史，逐一校验每个父提交对应的差异及新旧路径。多个引用共享历史时只在本批次内复用已通过检查的提交，最多记录 10 万个。每个引用仍独立执行策略和 10 万提交上限检查，删除引用仍检查整个旧树 |
| 内置平台任务执行器 | 领取、续租、结果回写和搜索索引构建使用独立事务，绕开全局写屏障。索引读取 Git 时仍与同仓 GC 互斥。SQLite 在文件间分批释放写锁，详见[索引构建](discovery.md) |
| 外部任务执行器 | 未带幂等键的 `IsPlatformTaskCancelled` 和 `RenewPlatformTask` 使用独立的任务事务，避免 Git 发布阻塞导入心跳。事务持有服务令牌行的键共享锁以协调撤权，续租检查任务状态、租约令牌与到期时间。领取、取消写入和结果回写仍使用全局事务 |
| 权限修改、转移与改名、合并队列、跨仓操作、维护及未列出的写入 | 使用全局独占写事务。持锁期间其他依赖该屏障的写入等待 |

带有非空 `idempotency-key` 的写请求仍执行全局互斥。相同令牌下，同一个方法和键可跨仓发生冲突。保留原有重放语义，防止并发更新不同仓库后才发现重键。已提交的操作可用同一凭据和相同请求重放，详见[兼容性说明](compatibility.md)。

## 授权、事件与一致性

PostgreSQL 的单仓事务先取得全局共享锁，阻止改名、授权变动和全局维护并发修改当前映射。仓库 ID、大小写不同的路径和 Git 历史路径使用同一把仓库锁。管理 RPC 仍按当前路径查找。取锁后重新验证凭据和权限。写事务使用 READ COMMITTED，等待后的版本检查能看到前一个事务已提交的内容。

事件 ID 用于管理员审计和跨仓通知的翻页。业务事务在分配第一个事件编号前取得全局事件锁，直至事务结束。Git 写入在规则检查后、发布引用和写未决日志之前取得该锁，避免等待超时后出现未登记的分支变更。这可以避免先提交的高编号事件推进游标，导致随后提交的低编号事件被跳过。回滚可能产生空号。提交阶段、同一令牌的使用时间和全局写操作仍可能造成短时等待。

## 排查等待

在 OpenGit 专用 PostgreSQL 数据库执行只读查询。应用无需额外监控权限。

```sql
SELECT pid, mode, classid, objid, objsubid, granted, pg_blocking_pids(pid)
FROM pg_locks
WHERE locktype = 'advisory'
  AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
ORDER BY granted, pid;
```

- `objsubid=1` 时，`objid=1330071892` 是全局读写屏障，`1330071893` 保护事件顺序，`1330071894` 串行化内置执行器和 gRPC 的任务回收、容量检查与领取。
- `objsubid=2` 且 `classid=1330071892` 时，`objid` 来自仓库 ID 的哈希。哈希碰撞只会让两个仓库额外等待。
- 默认锁等待上限为 5 秒。遇到 `ResourceExhausted` 时还要排查磁盘、连接和速率限制。先检查目标分支与业务状态，再决定是否重试。若仓库存在未决引用更新，按[运维说明](operations.md)处理，勿手工删除日志。

锁键的数据库解释见 [PostgreSQL 事务级咨询锁](https://www.postgresql.org/docs/17/functions-admin.html#FUNCTIONS-ADVISORY-LOCKS) 和 [pg_locks](https://www.postgresql.org/docs/17/view-pg-locks.html)。
