<!--
[INPUT]: Rust 2024 服务端、协议库、Git 适配器和临时实例。
[OUTPUT]: OpenGit 发布前审查发现、修复位置与回归入口。
[POS]: 记录风险判断，测试范围见 validation.md。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# OpenGit 发布前代码审查

## 1.1.0

审查 Rust 2024 工作区。根包为应用。九个内部库按协议、存储、权限与客户端边界核对。项目未声明最低编译器版本。验证工具链为 Rust 1.100.1。

| 优先级 | 违反的约束与影响 | 修复位置 | 验证 |
|---|---|---|---|
| 高 | WAL 检查点受旧读事务阻塞时，直接复制主库会漏掉已提交数据。备份必须包含最新已提交事务。 | [maintenance.rs](../crates/core/src/maintenance.rs) 在实例锁内调用 SQLite 备份接口。 | backup_includes_wal_with_an_old_reader 先复现缺行，再从备份读出最新值。 |
| 高 | 离线命令跳过数据库版本检查。旧程序能对新数据库执行恢复和回收。 | [store.rs](../crates/core/src/store.rs) 统一版本检查。[maintenance.rs](../crates/core/src/maintenance.rs) 在核对未决写入前拒绝不支持的版本。 | fresh_instance_and_damaged_backup 验证版本 99 下启动、校验、GC 和管理员重置均失败。 |
| 中 | CommitFile 把可执行文件和符号链接改为普通文件。仅编辑内容必须保留模式。 | [git/lib.rs](../crates/git/src/lib.rs) 沿用原模式，拒绝覆盖目录与子模块。 | file_edits_preserve_modes_and_reject_before_writing 用 Git 读回 100755 与 120000。 |
| 中 | 受保护分支拒绝直接编辑前已写入三个对象，浪费仓库配额。 | [code.rs](../crates/core/src/code.rs) 在建对象前检查规则，更新引用时再检查。文件和标签写入区分引用缺失与读取失败。 | 同一测试验证拒绝前后对象计数一致。 |
| 中 | 本地仓库推断和凭证助手继承多余的令牌、激活和恢复密钥。子进程应仅持有必需凭证。 | [client.rs](../crates/remote/src/client.rs) 统一移除 OpenGit 环境密钥。[repo.rs](../crates/cli/src/repo.rs) 仅在环境登录克隆时传递同主机令牌。 | git_subprocess_credentials 用临时 Git 检查环境，并验证真实克隆。 |
| 低 | Health 不返回数据库版本，文本输出仍显示空字段。 | [cli/lib.rs](../crates/cli/src/lib.rs) 只显示服务版本和就绪状态。管理员可用 Stats 查看数据库版本。 | 镜像启动后检查 og health。 |

保留单仓写锁、隔离包验证、引用提交前复核和 MR 双端校验。检查了工作流的只读构建权限、标签版本和双平台镜像清单。常规 Clippy 禁止警告。额外的 pedantic 检查仍有文档、传值和风格建议，含生成代码。多引用推送与停服升级限制见[兼容说明](compatibility.md)。
