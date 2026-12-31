<!--
[INPUT]: OpenGit 源码、锁定依赖、可写临时目录和可选 Linux procfs。
[OUTPUT]: 1.18.5 双库持续负载与浏览器 SSE 长测的离线校验、Linux 预算复验、持久索引与跨仓检索基准、元数据压测、未确认写入追查、大仓库传输和会话回收验证。
[POS]: 开发和发布前按需运行，验收预算见实施计划。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 性能基线、元数据负载、重启核对、大仓库传输与跨仓检索

在源码根目录运行。用例默认跳过，显式选择后先用小规模确认机器能启动服务并核对写入。

## 1.18.5 持续负载与低资源验收

在有足够空间的测试机上准备独立的 release 程序目录。使用下节的 Python 依赖和 PostgreSQL 本地工具。一次运行只使用脚本创建的临时数据。不要在采集延迟基线时并行编译或执行全量浏览器测试。

```sh
mkdir -p target/rc-1185
reports=$(mktemp -d target/rc-1185/soak.XXXXXXXX)
for engine in sqlite postgres; do
  python3 tests/soak.py --engine "$engine" --bin target/release \
    --seconds 7200 --drain 600 --output "$reports/soak-$engine.json"
done
```

[持续负载脚本](../tests/soak.py)只在临时进程关闭通用请求限频，保留认证限频。每 5 秒写入议题，每 6 轮绑定并下载附件，混合 Git 和索引查询。逐条比对 gRPC Subscribe 和 ListEvents 的事件 ID、仓库及代次，每分钟记录 RSS、文件描述符、连接、磁盘、临时文件、队列和流。停止写入后观察 10 分钟，重启后复核 Git HEAD、全部已确认议题及附件摘要。检查最终报告的 `status=passed`、`cleanup=true`、`restart_checked=issues` 和 `attachments_checked=attachments`。浏览器 SSE 使用[独立长测](../web/README.md#web-性能基线与发布前检查)验证两小时在线送达、断线重播、上游回收及历史回读。慢读和队列溢出使用独立故障轮次。

将浏览器两轮输出目录中的 `summary.json` 分别复制为 `$reports/sse-sqlite.json` 和 `$reports/sse-postgres.json`。在源码根目录运行 `python3 tests/check-soak.py "$reports"`。[检查脚本](../tests/check-soak.py)要求四份报告的 Core 摘要相同，两份浏览器报告使用同一 Web 构建，分别验证运行时长、采样连续性、事件数、令牌撤销及回收。两次采样或 SSE 轮次间隔达到两分钟时，报告无法证明持续运行。资源汇总列出首值、峰值和末值，结合原始分钟记录判断增长原因。

[Linux 预算脚本](../tests/linux-budget.sh)需要 Docker、cgroup v2 和含 Git 的本地原生 Linux 镜像。用同一构建生成的 Cargo JSONL 定位测试程序、服务和 Git 适配器，禁止用不同架构的模拟运行结果作为资源预算。

```sh
mkdir -p target/rc-1185
cargo test --release --locked --target "$TARGET" --test journeys --no-run \
  --message-format=json-render-diagnostics > target/rc-1185/build.jsonl
bash tests/linux-budget.sh "$GIT_IMAGE" target/rc-1185/build.jsonl all
```

`TARGET` 取原生的 `aarch64-unknown-linux-gnu` 或 `x86_64-unknown-linux-gnu`。容器限制为 2 核、2 GiB，禁用外部网络。可单独选择 `metadata`、`git` 或 `search`。保留日志中的二进制摘要、资源上限和完整测试结果。具体数据见[本地候选记录](validation.md#2026-12-31--1185-本地候选)。

## 可重复的双引擎基线

对照时，采集和检查命令均加 `--default-rate`，保留服务端默认通用限频。隔离压力轮次去掉该参数，另存目录，此时只对临时服务设置 `OPENGIT_RATE_PER_MINUTE=0`。检查器拒绝混用两种模式。Web 性能对照始终使用默认限频。

`tests/performance.py` 在独立临时目录启动真实 `opengit`，通过 gRPC、内置 Git、Raw、归档、附件和本地 PostgreSQL Unix 套接字采集每次请求耗时、查询计划、锁等待、RSS、文件描述符、磁盘和任务队列。报告包含二进制 SHA、系统、Git 版本、逐次样本和完整回读。它不会读取现有的 OpenGit 配置，也不会连接常驻实例。Python 依赖为 `grpcio`、`grpcio-tools`、`protobuf` 和 `psutil`，PostgreSQL 模式还需要 `initdb`、`pg_ctl`、`createdb` 和 `psql`。

```sh
mkdir -p target/perf-1183/pairs
for n in 1 2 3 4 5; do
  for engine in sqlite postgres; do
    for side in base candidate; do
      python3 tests/performance.py --default-rate --engine "$engine" --bin "target/perf-1183/$side" \
        --output "target/perf-1183/pairs/$engine-$side-$n.json"
    done
  done
done
python3 tests/check-performance.py --default-rate target/perf-1183/pairs
```

检查脚本要求每个数据库和构建各有五轮独立报告、样本数量和查询结果完整、队列归零、系统与 Git 版本一致。它用五轮 p95 中位数比较候选与基线，只有同时超过基线的 30% 和 5 毫秒才失败。该门槛用于隔离本机抖动，不能推导公网 SLA。Web 基线使用 `cd web && npm run test:performance -- --skip-build`，六份报告用 `npm run check:performance -- baseline/1.json baseline/2.json baseline/3.json candidate/1.json candidate/2.json candidate/3.json` 检查。

2026-12-31 在 macOS ARM64、10 个逻辑 CPU、32 GiB 内存、Rust 1.100.1、Git 2.56.1、PostgreSQL 17.11 上以 release 构建完成五轮交替报告。候选使用当前工作区，基线使用 1.18.2 release 二进制。低干扰 SQLite 复测使用 60 个常规样本和 1 轮 Git 操作。下表是五轮 p95 的中位数，单位为毫秒，括号为五轮最小至最大范围。

| 操作 | SQLite 基线 | SQLite 候选 | PostgreSQL 基线 | PostgreSQL 候选 |
|---|---:|---:|---:|---:|
| `ListCommentPage` | 4.27 (4.11–4.38) | 0.98 (0.95–1.15) | 38.33 | 2.83 |
| `ListNotifications` | 3.22 (3.04–4.07) | 0.73 (0.67–0.80) | 35.66 | 2.60 |
| `SearchResources` | 3.59 (3.57–5.98) | 2.35 (2.24–2.61) | 9.94 | 4.30 |
| `tree` | 2.40 (2.16–3.67) | 1.50 (1.49–1.74) | 7.83 | 2.88 |
| `archive` | 10.26 (9.51–11.62) | 9.43 (8.94–10.11) | 17.42 | 11.50 |
| `upload` | 12.49 (9.86–15.19) | 10.19 (8.47–12.85) | 23.57 | 13.10 |
| `download` | 2.48 (2.34–2.72) | 1.73 (1.67–2.07) | 8.58 | 3.20 |
| `clone` | 106.21 (93.80–114.99) | 102.79 (97.51–106.37) | 122.11 | 115.54 |
| `push` | 94.88 (94.08–108.18) | 92.39 (87.83–112.65) | 121.98 | 133.18 |
| `fetch` | 94.26 (83.07–119.83) | 91.95 (85.64–95.11) | 109.39 | 118.12 |

SQLite 候选的 RSS 结束中位数为 25.7 MiB，基线为 25.1 MiB。候选最多 22 个文件描述符和 5 条观测连接，基线分别为 19 和 4。连接池最多保留四条空闲数据库连接，因此资源数量不会全部下降。PostgreSQL 候选的 RSS 结束中位数为 20.5 MiB，基线为 20.3 MiB。上述 `connections` 是采样时的数据库观测值，不是连接池命中率。查询计划由 `repos` 主键、`thread`、`event_repo` 和 `inbox_pkey` 索引承载，旧的所有者加名称拼接查询在两种引擎均为全表扫描，已移除。

Web 三轮交替检查通过。p95 中位数为仓库 8.4→6.4 ms、Issue 23.4→10.4 ms、事件历史 14.9→9.0 ms、首页 FCP 140→120 ms、TTFB 96.4→72.5 ms、SSE 实时送达 508.3→504.5 ms、SSE 重播 11.3→10.0 ms。慢读模式生成 6,500 条评论，收到 `resync_required` 后读取 33 页、6,502 条快照事件，重连返回 200，取消后活动流为零。

以下结果属于同机回环测量。Git 传输受随机文件、客户端和本机调度影响，PostgreSQL 的 `push` 和 `fetch` 候选出现波动，不能据此宣称所有 Git 操作提速。Web 运行使用隔离 TLS 和 Chromium，未覆盖公网 Ingress、跨主机链路、多 Web 副本或外部对象存储。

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

2026-12-31 在 macOS ARM64 同机运行 `budget::big_git`。128 个 8 MiB 随机文件经 gRPC Git 适配器推送，源和克隆 HEAD 一致，取消归档后 55 ms 释放名额。服务进程树峰值 RSS 为 332,224 KiB，低于 1 GiB 门槛。该结果包含造数、推送和克隆，耗时 519.15 秒。1.18.5 在原生 Linux ARM64 容器中另按 2 核、2 GiB 上限运行，procfs 采样和回收结果见[候选验收记录](validation.md#linux-资源预算)。

## 持久索引与跨仓检索基准

在源码根目录显式运行以下用例。它启动隔离的 SQLite 服务，通过回环 gRPC 顺序提交四个仓库，每仓 100 个文件，每个文件 1,000 行。仅最后一个文件的最后一行含目标词，词前有 1,800 字节的多字节字符。逐次检查索引提交、文档总数、跨批次行号、命中片段以及是否有遗漏或回退。再改动第一个仓库的一个文件，断言新词只出现在该仓库，同时确认原有文件仍能检索。

```sh
cargo test --release --locked --test journeys search_load::indexed_search -- --ignored --exact --nocapture
```

2026-12-25 在 macOS ARM64 的一次 release 构建中，从提交 RPC 返回到索引就绪的四次耗时分别为 1,372、1,581、1,674、1,481 毫秒。单文件更新耗时 1,645 毫秒。以 100 毫秒间隔查询状态，包含后台调度、数据库等待和状态查询时间。增量构建复用未改变的 blob，但仍要复制新版本的逐行记录和清理旧记录。这个样本的增量耗时与首次构建接近。

四条独立连接同时开始，每条串行发起 10 次 `SearchResources` 代码字面量查询。下表按每组 40 次客户端观测值取最近秩分位数，单位为毫秒。

| 范围 | P50 | P95 | 最大值 |
|---|---:|---:|---:|
| 单仓 10 万行 | 44.7 | 52.0 | 52.6 |
| 四仓 40 万行 | 179.6 | 213.0 | 263.4 |

查询结束时服务 RSS 为 35,872 KiB，SQLite 主文件 313,356,288 字节，WAL 115,158,152 字节。文件包含其他元数据和可复用空间，RSS 是结束时的采样值。该样本只反映本机合成数据下的短时开销，无法据此推算生产 PostgreSQL、长时写入、复杂语法或冷缓存的服务指标。
