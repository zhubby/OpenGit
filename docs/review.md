<!--
[INPUT]: Rust 2024 服务端、协议库、Git 适配器和临时实例。
[OUTPUT]: 1.1.0 和 1.0.0 发布前审查发现、修复位置与回归入口。
[POS]: 记录风险判断，测试范围见 validation.md。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# OpenGit 发布前代码审查

## 1.1.0

以 v1.0.0 为基线审查 Rust 2024 工作区。根包为应用。九个内部库按协议、存储、权限与客户端边界核对。项目未声明最低编译器版本。验证工具链为 Rust 1.100.1。

| 优先级 | 违反的约束与影响 | 修复位置 | 验证 |
|---|---|---|---|
| 高 | WAL 检查点受旧读事务阻塞时，直接复制主库会漏掉已提交数据。备份必须包含最新已提交事务。 | [maintenance.rs L144](../crates/core/src/maintenance.rs#L144) 在实例锁内调用 SQLite 备份接口。 | backup_includes_wal_with_an_old_reader 先复现缺行，再从备份读出最新值。 |
| 高 | 离线命令跳过数据库版本检查。旧程序能对新数据库执行恢复和回收。 | [store.rs L123](../crates/core/src/store.rs#L123) 统一版本检查。[maintenance.rs L185](../crates/core/src/maintenance.rs#L185) 在核对未决写入前拒绝不支持的版本。 | upgrade_and_damaged_backup 验证版本 99 下启动、校验、GC 和管理员重置均失败。 |
| 中 | CommitFile 把可执行文件和符号链接改为普通文件。仅编辑内容必须保留模式。 | [git/lib.rs L151](../crates/git/src/lib.rs#L151) 沿用原模式，拒绝覆盖目录与子模块。 | file_edits_preserve_modes_and_reject_before_writing 用 Git 读回 100755 与 120000。 |
| 中 | 受保护分支拒绝直接编辑前已写入三个对象，浪费仓库配额。 | [code.rs L73](../crates/core/src/code.rs#L73) 在建对象前检查规则，更新引用时再检查。文件和标签写入区分引用缺失与读取失败。 | 同一测试验证拒绝前后对象计数一致。 |
| 中 | 本地仓库推断和凭证助手继承多余的令牌、激活和恢复密钥。子进程应仅持有必需凭证。 | [client.rs L16](../crates/remote/src/client.rs#L16) 统一移除新旧环境密钥。[repo.rs L150](../crates/cli/src/repo.rs#L150) 仅在环境登录克隆时传递同主机令牌。 | git_subprocess_credentials 用临时 Git 检查环境，并验证真实克隆。 |
| 低 | Health 不返回数据库版本，文本输出仍显示空字段。 | [cli/lib.rs L193](../crates/cli/src/lib.rs#L193) 只显示服务版本和就绪状态。管理员可用 Stats 查看数据库版本。 | 镜像启动后检查 og health。 |

保留单仓写锁、隔离包验证、引用提交前复核和 MR 双端校验。检查了工作流的只读构建权限、标签版本和双平台镜像清单。常规 Clippy 禁止警告。额外的 pedantic 检查仍有文档、传值和风格建议，含生成代码。多引用推送与停服升级限制见[兼容说明](compatibility.md)。

## 1.0.0 发布前代码审查

按应用审查单包项目。公共库主要导出生成的 gRPC 类型。项目使用 Rust 2024，未声明最低编译器版本。验证工具链为 Rust 1.100.1。

### 已修复的问题

| 优先级 | 问题与规则 | 修复位置 | 验证 |
|---|---|---|---|
| 高 | Git 跳过缺失的接收钩子，允许直接推送保护分支。保护策略失效时应拒绝写入。 | [transport.rs L40](https://github.com/zhubby/OpenGit/blob/v1.0.0/src/transport.rs#L40) 校验链接与可执行文件，每次推送独立固定钩子。 | actual_git 删除和替换链接后推送失败，主分支未移动。 |
| 高 | 恢复把 Git 读取错误当成引用不存在，提前清除未决记录。必须区分缺失与读取失败。 | [git.rs L104](https://github.com/zhubby/OpenGit/blob/v1.0.0/src/git.rs#L104) 核对退出码。异常时保留日志。 | recovery_keeps_intent_when_git_is_unavailable 移走仓库后校验失败，放回后成功。 |
| 高 | 请求重放仅检查读权限，降权后仍可取回草稿。缓存命中必须复核原操作权限。 | [store.rs L377](https://github.com/zhubby/OpenGit/blob/v1.0.0/src/store.rs#L377) 按 RPC 复核当前角色。 | replay_rechecks_release_permission 先验证同权重试，再验证降权拒绝。 |
| 高 | 合并条件继续采信已被移出仓库的检查签发人。准入应使用当前授权。 | [merge.rs L211](https://github.com/zhubby/OpenGit/blob/v1.0.0/src/merge.rs#L211) 复核签发人、令牌范围与有效期。规则与上报统一检查名大小写。 | stale_approvals_conflict_and_replay 验证撤权后审批与检查同时失效。 |
| 中 | 转移接口提前返回仓库状态，泄露私有路径。无权访问与资源不存在应返回同一错误。 | [repos.rs L179](https://github.com/zhubby/OpenGit/blob/v1.0.0/src/repos.rs#L179) 先校验可见性，允许指定接收者接受转移。 | transfer_hides_private_repositories 和 privileges_and_lifecycle 覆盖两条路径。 |
| 低 | 大小累加和类型转换缺少溢出检查。外部长度应先校验再换算。 | [maintenance.rs L8](https://github.com/zhubby/OpenGit/blob/v1.0.0/src/maintenance.rs#L8) 检查转换和加法。[releases.rs L196](https://github.com/zhubby/OpenGit/blob/v1.0.0/src/releases.rs#L196) 先检查分块与剩余长度。 | 附件长度与摘要测试。未构造超出有符号 64 位范围的文件系统。 |

### 保留的设计与边界

- 使用不可变仓库 ID 构造磁盘路径。接收钩子在引用更新前再鉴权。合并同时校验两端提交。
- 审查使用格式检查、Clippy 常规和 pedantic 诊断、真实进程集成测试。生成客户端的文档风格提示未改动。常规 Clippy 禁止警告。
- 管理员应限制数据目录写权限。测试覆盖逻辑故障，不覆盖主机被接管或真实断电。详见[验收记录](validation.md)。
