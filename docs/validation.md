<!--
[INPUT]: 实例进程、Git 命令、容器、压力测试和构建输出。
[OUTPUT]: 1.0.0 验收证据及适用边界。
[POS]: 区分交付、实测与待验证项，供发布检查使用。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# Odyssey 1.0.0 本地验收

2026-12-17。Rust 1.100.1、protoc 25.3、SQLite 3.54.1。
macOS arm64 使用 Git 2.56.1。Linux x86_64 容器使用 Git 2.39.5。
使用独立临时目录、生成客户端和真实 Git 子进程。没有访问生产仓库。

## 实施单元与证据

| 计划单元 | 已覆盖的主要行为 | 测试入口 |
|---|---|---|
| U01、U05、U06 | Git helper 握手、首次推送、克隆、增量拉取、越权拒绝、保护分支、代码读取和归档 | actual_git、stream_and_snapshot |
| U02、U07 | 实例锁、迁移、旧程序拒绝新库、恢复校验、损坏备份拒绝、未决合并幂等重放 | upgrade_and_damaged_backup、stale_approvals_conflict_and_replay |
| U03、U04 | 激活、邀请、团队、撤权、同名并发创建、令牌撤销、转移、归档和还原 | privileges_and_lifecycle、team_release_restore |
| U08、U09 | 共享编号、幂等创建、条件更新、事件续读、失效游标和 CI 上报权限 | stream_and_snapshot、team_release_restore |
| U10 | 行内讨论、审批、作者自批拒绝、过期审批、合并冲突、关联 Issue 关闭 | stale_approvals_conflict_and_replay、team_release_restore |
| U11、U12 | 标签保护、附件长度与摘要、恢复后下载、中文检索、已撤权通知、导出 | upgrade_and_damaged_backup、team_release_restore、stream_and_snapshot |
| U13 | 协作旅程、真实进程、Linux 资源测量、离线打包和容器启动 | journeys、budget、独立冒烟验证 |

- [正常旅程](../tests/journeys.rs) 与[异常场景](../tests/scenarios/failures.rs) 合计九项。macOS 上九项通过。早期断网 Linux 容器通过当时的六项。新增场景见[审查记录](review.md)。
- 独立 grpcurl 使用临时 CA 访问 TLS 实例，激活、查询 SQLite、建仓和 Git TLS 克隆均通过。
- Linux 发布包内七个文件的 SHA-256 校验通过。使用已含 Git 的本地 Debian 兼容镜像离线构建。非特权容器启动、SIGTERM 退出、停服 verify 通过。
- [发布工作流](../.github/workflows/ci.yml) 在两个原生 Linux 平台运行常规测试和镜像冒烟测试。正式产物摘要见[发行页](https://github.com/zhubby/odyssey/releases/tag/v1.0.0)的 SHA256SUMS。按标签对应的 Actions 运行记录核对结果。

## 资源预算

[两项重型测试](../tests/scenarios/budget.rs) 单独运行。条件为本机虚拟化 Linux x86_64、2 vCPU、2 GiB、网络隔离、回环 gRPC、测试构建。数据用于开发期基线。长测之后调整了只读事务、双向传输和超时，最终包另做功能回归。

- 空库首次连接约 173 ms。独立空闲服务运行五分钟后 RSS 为 9852 KiB。
- 20 个账号、100 个仓库、10000 个工作项。10 个客户端在读取工作项和写入偏好之间按 9 比 1 切换。每次调用后等待 30 ms。持续 600 秒，109954 次成功，P95 为 88.545 ms。
- 128 个 8 MiB 随机文件，一次推送与一次不检出克隆。克隆时保留一个未消费的归档流。提交 ID 一致。按 100 ms 间隔采样服务和 Git 子进程，RSS 合计峰值 766216 KiB。

## 证据边界

- 只在独立目录恢复和模拟崩溃写入点。没有物理断电、真实满盘或异机灾备演练。未测外部网络和不同架构下的长时间负载。
- 本地 Linux 常规验证用测试构建。发布工作流另用优化构建。未在生产环境部署。
- 首版只提供 gRPC 和 Git 适配器。备份需停服。外部执行 CI。详细差异见[兼容说明](compatibility.md)。
