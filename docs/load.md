<!--
[INPUT]: OpenGit 源码、锁定依赖、可写临时目录和可选 Linux procfs。
[OUTPUT]: 元数据压测、未确认写入追查、大仓库传输和会话回收验证。
[POS]: 开发和发布前按需运行，验收预算见实施计划。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 元数据负载、重启核对与 Git 大仓库传输

在源码根目录运行。用例默认跳过，显式选择后先用小规模确认机器能启动服务并核对写入。

```sh
cargo test --locked --test journeys load::metadata_load -- --ignored --exact --nocapture
```

完整规模用 release 构建。建议在隔离公网、限制 2 核与 2 GiB 内存、使用本地 SSD 的 Linux 环境运行。预留空闲、造数、负载和重启核对的时间，Linux 上总耗时超过 15 分钟。

```sh
OPENGIT_LOAD=full cargo test --locked --release --test journeys load::metadata_load -- --ignored --exact --nocapture
```

Linux 也可使用原入口 `cargo test --locked --release --test journeys budget::resource_budget -- --ignored --exact --nocapture`，固定运行完整规模。两条命令选一条即可。普通入口只接受未设置或值为 `full` 的 `OPENGIT_LOAD`。

| 模式 | 账号 | 仓库 | 初始工单 | 并发客户端 | 最短负载时间 |
|---|---:|---:|---:|---:|---:|
| 短测 | 4 | 4 | 20 | 2 | 2 秒 |
| 完整 | 20 | 100 | 10,000 | 10 | 600 秒 |

## 实例与工作负载

- 测试启动独立的 `opengit` 进程，清空子进程继承的环境，使用新临时目录、SQLite 和回环随机端口。定时维护关闭。所有客户端共用一个源 IP，造数和逐项回读也会消耗请求额度，因此仅在这个子进程设置 `OPENGIT_RATE_PER_MINUTE=0`。运行不需要传入服务地址、数据库连接或账号令牌。
- 空库从启动到 gRPC 健康检查就绪应在 10 秒内。Linux 完整模式在同一进程空闲 300 秒后，用 `/proc/<pid>/status` 的 `VmRSS` 核对服务 RSS 不超过 128 MiB。其他系统跳过 RSS 检查。
- 管理员建立内部可见仓库，平均分配初始工单。每个客户端用独立连接，在两个账号间轮换。每轮按客户端错开写入位置，发出 9 次 `GetItem` 和 1 次 `CreateIssue`，调用之间等待 30 毫秒。到达时限后完成当前轮。
- 读取按固定步长遍历预置工单，逐字段比对。写入使用客户端编号和轮次组成的唯一标题，检查响应的仓库、编号、标题、作者、类型和状态。每个成功响应都单独保留。
- 所有客户端结束后终止服务进程，用原临时目录重新启动，再用管理员令牌读回所有预置工单与成功写入的工单。相同仓库内重复编号、读不到或字段不一致均判为失败。

## 如何读结果

`elapsed` 包含客户端等待与末轮收尾。延迟记录单次客户端调用，包含失败和超时，排除等待、造数与重启回读。按升序取第 ⌈0.95 × 样本数⌉ 个耗时。分别报告 `read_p95`、`write_p95` 和合并后的 `p95`，合并值应不超过 200 毫秒。

`reads` 和 `writes` 统计发起次数。gRPC 报错、单次负载调用超过 5 秒或内容不符都会计入 `errors`。失败率 `error_rate` 为失败次数除以总次数。要求读写比为 9 比 1、零失败、`restart_checked` 等于写入数、`seed_mismatches` 与 `mismatches` 均为零。测试不重试失败请求。

若写入报错或超时，重启后另用 `ListItems` 按仓库和作者翻页比对唯一标题。`unconfirmed` 是未收到成功响应的写入数，`found` 是仍可读到的数量，`absent` 是遍历结束未找到的数量。查询报错或超过整批 30 秒追查预算的计入 `unknown`。这些诊断不改变原失败计数。

保留完整输出，另记录提交、构建模式、系统架构、CPU 和内存限制、磁盘、Rust 及 Git 版本。该用例走回环 gRPC，客户端与服务共享机器，无法反映跨机局域网时延。默认限流、PostgreSQL、Git 大对象传输和断电恢复需分别验证。[实施计划](plans/2026-12-15-001-feat-opengit-code-hosting-plan.md)列出了完整验收条件。

## 单独验证大仓库传输

在带有 Git 客户端和 procfs 的 Linux 隔离容器中执行。预留至少 6 GiB 临时空间，使用 2 核与 2 GiB 内存上限。仅使用临时 SQLite 数据卷，运行前移除外部数据库连接配置。

```sh
cargo test --locked --release --test journeys budget::big_git -- --ignored --exact --nocapture
```

用例生成 128 个 8 MiB 随机文件并推送。随后让一条归档下载保持未消费状态，同时克隆同一仓库并核对源和克隆的 HEAD。每 100 毫秒采样服务进程及其子进程的 RSS，总峰值需小于 1 GiB。独立的 Git 客户端不计入该数值。取消归档后，通过监控接口检查活跃传输名额在 30 秒内归零。
