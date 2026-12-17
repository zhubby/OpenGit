<!--
[INPUT]: Rust 2024 服务端、协议库、Git 适配器和临时实例。
[OUTPUT]: 1.0.0 发布前审查发现、修复位置与回归入口。
[POS]: 记录风险判断，测试范围见 validation.md。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 1.0.0 发布前代码审查

按应用审查单包项目。公共库主要导出生成的 gRPC 类型。项目使用 Rust 2024，未声明最低编译器版本。验证工具链为 Rust 1.100.1。

## 已修复的问题

| 优先级 | 问题与规则 | 修复位置 | 验证 |
|---|---|---|---|
| 高 | Git 跳过缺失的接收钩子，允许直接推送保护分支。保护策略失效时应拒绝写入。 | [transport.rs L40](../src/transport.rs#L40) 校验链接与可执行文件，每次推送独立固定钩子。 | actual_git 删除和替换链接后推送失败，主分支未移动。 |
| 高 | 恢复把 Git 读取错误当成引用不存在，提前清除未决记录。必须区分缺失与读取失败。 | [git.rs L104](../src/git.rs#L104) 核对退出码。异常时保留日志。 | recovery_keeps_intent_when_git_is_unavailable 移走仓库后校验失败，放回后成功。 |
| 高 | 请求重放仅检查读权限，降权后仍可取回草稿。缓存命中必须复核原操作权限。 | [store.rs L377](../src/store.rs#L377) 按 RPC 复核当前角色。 | replay_rechecks_release_permission 先验证同权重试，再验证降权拒绝。 |
| 高 | 合并条件继续采信已被移出仓库的检查签发人。准入应使用当前授权。 | [merge.rs L211](../src/merge.rs#L211) 复核签发人、令牌范围与有效期。规则与上报统一检查名大小写。 | stale_approvals_conflict_and_replay 验证撤权后审批与检查同时失效。 |
| 中 | 转移接口提前返回仓库状态，泄露私有路径。无权访问与资源不存在应返回同一错误。 | [repos.rs L179](../src/repos.rs#L179) 先校验可见性，允许指定接收者接受转移。 | transfer_hides_private_repositories 和 privileges_and_lifecycle 覆盖两条路径。 |
| 低 | 大小累加和类型转换缺少溢出检查。外部长度应先校验再换算。 | [maintenance.rs L8](../src/maintenance.rs#L8) 检查转换和加法。[releases.rs L196](../src/releases.rs#L196) 先检查分块与剩余长度。 | 附件长度与摘要测试。未构造超出有符号 64 位范围的文件系统。 |

## 保留的设计与边界

- 使用不可变仓库 ID 构造磁盘路径。接收钩子在引用更新前再鉴权。合并同时校验两端提交。
- 审查使用格式检查、Clippy 常规和 pedantic 诊断、真实进程集成测试。生成客户端的文档风格提示未改动。常规 Clippy 禁止警告。
- 管理员应限制数据目录写权限。测试覆盖逻辑故障，不覆盖主机被接管或真实断电。详见[验收记录](validation.md)。
