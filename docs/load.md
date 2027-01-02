<!--
[INPUT]: OpenGit 源码、锁定依赖、可写临时目录和可选 Linux procfs。
[OUTPUT]: 1.18.5 双库持续负载与浏览器 SSE 长测的离线校验、Linux 预算复验、持久索引与跨仓检索基准、元数据压测、未确认写入追查、大仓导入的首次预检、Git 来源公告和抓取、LFS 并发下载、失败重试与 Git 发布耗时、对象完整性、并发读取与万行会话对照、大仓库传输和会话回收验证。
[POS]: 开发和发布前按需运行，验收预算见实施计划。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 性能基线、元数据负载、重启核对、大仓库传输与跨仓检索

在源码根目录运行。用例默认跳过，显式选择后先用小规模确认机器能启动服务并核对写入。

## 大仓导入期间并发读取

在 `web/` 下使用 Node.js 22、Playwright Chromium、Git、OpenSSL 和本机 Rust 工具链运行。加 `--postgres` 时还需将 PostgreSQL 的 `initdb`、`pg_ctl` 和 `psql` 加入 PATH。每条命令都建立独立实例，后两条复用第一条的构建。

```sh
npm run test:integration:local -- --import-performance --postgres
npm run test:integration:local -- --import-performance --skip-build
npm run test:integration:local -- --import-performance --postgres --many-sessions --skip-build
```

[大仓脚本](../web/scripts/integration-import-performance.mjs)在回环 GitLab 测试服务上生成 1,000 个提交、6,000 个文件和 47 个分支。每档单独导入一个私有仓库，从确认到首次观测到终态后约 2 秒，依次以 8、32、64 个请求并发读取。每批等上一批全部结束后再发，发起间隔至少 250 毫秒。四类请求等量分配，发起人读取任务详情、导入列表和顶栏任务，另一账号读取已有仓库摘要。最高一档由 Chromium 确认导入并跟踪任务卡，浏览器自动轮询另计。仅在临时实例关闭通用请求限频，保留认证、权限和事务容量限制。并发数指每批 HTTP 请求数，实际速率受批次间隔和最慢请求限制。

在 `playwright-report/integration-local-*/summary.json` 查看 `importPerformance.runs`。每档记录实际请求数、每秒速率、分接口延迟和错误、从独立只读连接观察到的任务阶段及每次请求发出时的阶段。耗时分位数采用最近秩法，单位为毫秒，包含失败请求。验收要求覆盖发布阶段，所有读取成功且各自低于 5 秒，浏览器轮询正常，任务一次完成且 Git 核验通过，目标引用名和对象 ID 与来源完全一致，另一账号在导入前后读取任务均返回 404。所有档位计时结束后，脚本对每个目标裸仓运行 `git fsck --full --strict`，成功后记录 `fsck=true`。最后核对 `cleanup` 和 `tokenRevoked`。

### 大仓预检耗时

[预检](../crates/cli/src/import_git.rs)先核对来源公告和抓取后的引用，再遍历可达对象。每个对象 ID 只入队一次。待处理目录树达到 64 棵时，扫描器在临时裸仓中启动一个[批量读取进程](../crates/cli/src/import_tree.rs)，每次最多请求 64 棵，逐棵核对 ID、类型、长度和内容，逐条解析原始文件名和子模块模式。最多暂存 4,096 棵树的 ID 和长度。未达到启动门槛时沿用 libgit2。抓取仍开启 `fetch.fsckObjects`，扫描保留对象和 LFS 限额，超过 1,024 字节的普通文件只读取对象头。

2027-01-02 在本地 Apple Silicon、Git 2.56.1 上，对照 `88a72dc` 和批量读取版本的 release 导入进程。每个样本交替运行两个版本各三次，均从空目录通过回环 Git Smart HTTP 抓取。下表为中位数，单位为秒。总耗时从发送本地套接字 `preview` 请求算到收到成功响应，包含抓取和快照写入，不含 Web 排队。另按每次 Git Trace2 记录扣除 `ls-remote`、`init`、`fetch` 和 `show-ref` 耗时，余下时间包含扫描、进程启动和快照处理。

| 样本 | 原版预检 | 批量预检 | 耗时降幅 | 原版扣除四步后 | 批量扣除四步后 |
|---|---:|---:|---:|---:|---:|
| 47 分支，51,000 个对象 | 1.749 | 1.612 | 7.9% | 0.584 | 0.468 |
| 同一历史，重新打包 | 1.741 | 1.470 | 15.6% | 0.711 | 0.432 |
| 小文件历史，82,400 个对象 | 5.659 | 4.154 | 26.6% | 3.024 | 1.538 |

第一组使用上文大仓脚本的固定历史。第二组从同一仓库克隆，在来源执行 `git -c pack.threads=4 repack -a -f -d --window=40 --depth=80`。两组展开后均为 447,852,412 字节。第三组通过 `git fast-import` 创建 800 次提交，每次更新 50 个小文件，涉及 41,600 棵目录树，展开后为 258,950,720 字节。

18 次预检的引用、可达对象数、展开字节和完整快照均与基线一致，临时仓均通过 `git fsck --full --strict`。优化后三组 `fetch` 中位耗时分别为 1.029、0.909 和 2.498 秒。样本不含 LFS 数据传输，生产网络和来源服务器负载会改变预检总耗时。

### 大仓首次导入

2027-01-02 在本地 Apple Silicon 和 Git 2.56.1 上，对照 `b4281e6` 与本轮修改后的 release 导入进程。每次使用新任务和空目录，均通过回环 Smart HTTP 抓取。下表沿用[预检耗时](#大仓预检耗时)的样本和计时范围，两个版本交替运行，各取三轮中位数，单位为毫秒。扣除四步后的时间包含历史扫描、进程启动和快照处理。

| 样本 | 原版预检 | 新版预检 | 耗时降幅 | 原版扣除四步后 | 新版扣除四步后 |
|---|---:|---:|---:|---:|---:|
| 47 分支，51,000 个对象 | 1,624 | 1,539 | 5.2% | 461 | 387 |
| 同一历史，重新打包 | 1,469 | 1,421 | 3.3% | 430 | 368 |
| 小文件历史，82,400 个对象 | 4,198 | 4,046 | 3.6% | 1,544 | 1,357 |

[批量目录读取器](../crates/cli/src/import_tree.rs)对原始名称严格递增的目录直接检查相邻项。一旦顺序变化，回扫一次前缀并用集合检查整棵树，允许 Git 合法的目录排序，拒绝非相邻重名。每次扫描只在批量读取时分配 65,536 个槽位，完整对象 ID 和子模块标记同时匹配才省略重复入队。各任务不共享对象。18 次快照的引用、对象数、展开字节和完整清单均与对应基线一致，所有临时仓库通过 `git fsck --full --strict`。

[首次 LFS 测试](../tests/import-retry.py)需要与[预检重试](#大仓预检重试)相同的工具。`BASELINE_WORKER` 指向原版进程。只检查当前版本时省略第一条 Python 命令和 `--baseline` 参数。

```sh
cargo build --locked --release --bin opengit-import
reports=$(mktemp -d)
python3 tests/import-retry.py "$BASELINE_WORKER" "$reports/serial.json" --first-lfs --expect-peak 1
python3 tests/import-retry.py target/release/opengit-import "$reports/parallel.json" \
  --first-lfs --expect-peak 4 --baseline "$reports/serial.json"
```

在第一组历史上加入只在旧提交出现的指针和重复指针，共 51,044 个 Git 对象、40 个唯一 LFS 对象，LFS 合计 2,949,120 字节。回环服务每个对象 GET 延迟 40 毫秒。两版各三次，分别测得 1 和 4 个并发下载。LFS 阶段从服务收到第一批请求计至预检返回，耗时中位数由 2,319 降至 663 毫秒，下降 71.4%。含 Git 抓取的首次预检由 3,903 降至 2,144 毫秒，下降 45.1%。两版每次 Git 响应体均为 3,548,306 字节。此处未测生产带宽、Web 排队和确认后的发布。

脚本检查 32 加 8 个对象的两批请求、授权头作用域、完整引用与快照、逐个文件内容和不可达对象，再分别模拟下载返回 503、内容损坏和在途取消，检查失败后没有可发布的快照、LFS 文件和活跃任务。来源抓取仍使用原有完整性检查。[生产抓取采样](cluster-gitlab.md#大仓预检与抓取)中来源传输和处理占比更高，不能按本地比例推算生产收益。

### Git 来源抓取

[抓取对照脚本](../tests/import-fetch.py)使用与[预检重试](#大仓预检重试)相同的工具。`BASELINE_WORKER` 指向改动前保留的 release 导入进程。只验收当前版本时可省略 `--baseline`。两版交替运行，每轮创建新任务和空目录。

```sh
cargo build --locked --release --bin opengit-import
reports=$(mktemp -d)
python3 tests/import-fetch.py target/release/opengit-import "$reports/fetch.json" \
  --baseline "$BASELINE_WORKER" --expect-prefixes -n 5 --v0-rounds 5
```

Git Trace2 分别记录读取首次引用公告和执行 `git fetch` 的耗时。首次预检从发送本地套接字请求计至收到结果，包含抓取、历史扫描和快照写入。Git 流量按 HTTP 响应体计，不含 HTTP 头。回环服务先缓冲响应，再交给客户端，未模拟生产 GitLab 的带宽和并发。

`--expect-prefixes` 检查 v2 首次公告请求只指定 HEAD、分支、标签和 notes。每次独立核对默认分支、引用、对象数、展开字节、快照和授权头，用 `git fsck --full --strict --no-reflogs --unreachable` 检查完整性和可达性。另模拟来源忽略前缀提示，多返回 61,001 条范围外引用，包含非 UTF-8 名称，总公告超过 4 MiB。该项只核对结果，不计入耗时中位数。

2027-01-02 在本地 Apple Silicon、Git 2.56.1 上对照 `3983cbb` 和修改后的导入进程。下表按原版 → 新版列出各五轮中位数，单位为毫秒。前三组为协议 v2，最后一组强制使用 v0。

| 样本 | 首次公告 | Git 抓取 | 抓取变化 | 完整预检 | 预检变化 |
|---|---:|---:|---:|---:|---:|
| v2，47 个分支 | 104 → 89 | 938 → 915 | −2.4% | 1,709 → 1,710 | +0.05% |
| v2，3,047 个分支和标签 | 107 → 91 | 2,201 → 1,501 | −31.8% | 2,962 → 2,331 | −21.3% |
| v2，另有 1 万条合并请求引用 | 117 → 91 | 962 → 923 | −4.0% | 1,739 → 1,708 | −1.8% |
| v0，同一合并请求样本 | 78 → 66 | 984 → 936 | −4.9% | 1,731 → 1,693 | −2.2% |

前两组共用 51,000 个对象的历史。第二组增加 1,500 个分支和 1,500 个标签，均指向同一提交。临时裸仓的 `git fetch` 关闭自动维护和提交图写入，省去大量松散引用的再次打包。两组的 Git 响应字节均未变化，仍校验收到的对象和实际引用。

后两组在第一组上增加附注标签、notes 及 1 万条合并请求引用。只有前两项在导入范围内，最终均为 49 条引用和 51,004 个对象，合并请求独有的提交未进入快照。v2 [按前缀请求公告](imports.md#预检与确认)后，首次公告从 752,242 降至 3,304 字节，Git 响应体合计从 4,288,363 降至 3,539,425 字节，均为 5 次 HTTP 请求。对象包响应仍为 3,532,574 字节。v0 沿用探测时的公告，两版均为 3 次请求、5,037,545 字节。以上结果不能推算[生产 GitLab 抓取](cluster-gitlab.md#大仓预检与抓取)的耗时降幅。

同版导入进程在本地 PostgreSQL、真实 TLS 和 1 万条 Web 会话下回归。8、32、64 并发分别完成 184、992、1,664 次进度读取，合计 2,840 次，零失败。三次发布均核对 47 条引用，通过完整性检查。此项与抓取计时分开运行。

### 大仓预检重试

[回环重试脚本](../tests/import-retry.py)使用 Node.js 22 和已装依赖的 Web 大仓生成器，另需 Python 3、Git 和本地 release 导入进程。两个版本应在同一台机器上依次运行，报告写入新文件。下例中 `BASELINE_WORKER` 指向改动前保留的导入进程。只验收当前版本时，可以省略基准命令和 `--baseline` 参数。

```sh
cargo build --locked --release --bin opengit-import
reports=$(mktemp -d)
python3 tests/import-retry.py "$BASELINE_WORKER" "$reports/before.json"
python3 tests/import-retry.py target/release/opengit-import "$reports/after.json" \
  --baseline "$reports/before.json" --expect-incremental
```

前三组从 51,000 个对象的历史创建带 LFS 指针、标签、notes 和独立分支的仓库。首次下载 LFS 时返回 HTTP 503，重试前分别保留原引用、推进默认分支一次、删除带独有对象的分支。第四组不含 LFS，在首次公告生成后推进默认分支，检查预检返回 `SNAPSHOT_CHANGED`，原任务重试时使用新引用。首次失败均不得生成可发布的快照。

每轮从发出本地套接字请求计时至导入进程返回。Git 响应字节包括回环 Smart HTTP 的公告、协商及对象包响应体，排除 HTTP 头和 LFS。每次成功后独立核对默认分支、完整引用及摘要、对象数、展开字节、LFS 清单和内容，再运行 `git fsck --full --strict --no-reflogs --unreachable`，要求没有不可达对象。传入 `--expect-incremental` 时，这四组的重试 Git 响应字节必须低于首次抓取的十分之一。除推进默认分支后重试的一组，其余三组都要求重试不再传包。

2027-01-02 在本地 Apple Silicon 和 Git 2.56.1 上对照 `9592421` 和[增量抓取实现](../crates/cli/src/import_retry.rs)。每版每组各三轮，下表是中位数。合计按每轮首次失败耗时加重试耗时计算，排除人工等待与 Web 排队。

| 首次失败与重试条件 | 原版重试（秒） | 新版重试（秒） | 重试降幅 | 原版合计（秒） | 新版合计（秒） | 重试 Git 响应字节，原版 → 新版 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| LFS 503，引用不变 | 1.599 | 0.872 | 45.5% | 3.161 | 2.461 | 3,539,784 → 6,927 |
| LFS 503，新增提交 | 1.612 | 0.884 | 45.2% | 3.244 | 2.500 | 3,540,068 → 8,088 |
| LFS 503，删除独立分支 | 1.605 | 1.065 | 33.6% | 3.170 | 2.711 | 3,539,357 → 6,799 |
| 抓取期间默认分支变化 | 1.490 | 0.698 | 53.2% | 2.701 | 2.319 | 3,539,014 → 6,549 |

24 次重试全部通过快照与完整性检查。新版仅新增提交组再次传输对象包，含协商数据的该次包响应为 1,161 字节。删除分支时需先重打包并清理独有对象。抓取期间引用变化时，新版先扫描实际抓取的历史并登记短期缓存，首次失败中位耗时从 1.208 秒增至 1.622 秒，计入重试后合计仍下降约 14%。这些结果只覆盖[可复用的同任务重试](imports.md#预检失败后重试)，不能推算首次成功导入或生产网络下的提速。

同一构建另以 PostgreSQL 和一万行会话运行一次常规导入并发回归。8、32、64 并发分别完成 192、832、1,728 次混合读取，无失败。64 并发时任务详情 P95 为 155.85 毫秒。三次导入各核对 47 条引用并通过完整性检查。这组并发回归没有注入预检失败。

### Git 发布耗时

`observedPublishingMs` 是首次观察到 `publishing` 到下一次观察到不同阶段的时间差。这个区间包括导入进程核对目标、原子推送和回读引用。本用例没有 LFS 对象。预检耗时见 `previewMs`。`stages` 中首次出现 `done` 的时间表示确认返回后到完成的总耗时。阶段只在每批请求前采样，通常间隔约 250 毫秒，慢请求会拉长间隔。`publishing.p95` 单独统计发布期间发起的读请求延迟。

2027-01-02 在本地 Apple Silicon、Node.js 22、PostgreSQL 和回环 GitLab 上固定 Web 构建、导入进程和 10,000 条会话占位记录。每个版本各跑三轮，每轮每档导入一次同一份 51,000 个对象的仓库。下表列出三轮中位数，单位为秒，不含预检。

| 并发读取数 | 原版发布 | 复用对象类型后发布 | 再合并写入后发布 | 原版确认到完成 | 两项优化后确认到完成 |
|---:|---:|---:|---:|---:|---:|
| 8 | 6.77 | 4.27 | 3.51 | 7.28 | 4.26 |
| 32 | 7.52 | 4.51 | 3.76 | 8.27 | 4.52 |
| 64 | 7.52 | 4.77 | 3.76 | 8.28 | 4.51 |

[对象图遍历](../crates/git-storage/src/lib.rs)在一次调用中按对象 ID 缓存最多 65,536 个实际类型，满后清空再填充。每条引用仍需核对预期类型。[隔离包接收](../crates/git-storage/src/incoming.rs)用 64 KiB 缓冲合并发往 libgit2 索引器的小块写入，检查尾块写入结果后再提交索引。对象、差量、配额和路径检查保持不变。

27 次导入均一次完成，47 个分支逐一匹配，所有目标仓库通过完整性检查。原版、仅复用类型和两项优化后的并发读取分别为 12,840、9,472 和 8,056 次，均无失败。导入越快，计时窗口内发出的请求越少。64 并发下，原版和两项优化后的混合读取 P95 中位数分别为 145.06 和 163.18 毫秒，任务详情分别为 132.01 和 151.73 毫秒。仅看发布时段，混合读取 P95 从 141.93 增至 171.99 毫秒，完成后为 125.18 和 126.82 毫秒。此处每次仅导入一个仓库，生产网络、多个大仓同时导入和大规模 LFS 传输需单独测量。

### 对照 Web 会话表规模

`--many-sessions` 仅与 `--import-performance` 一起使用。计时前在临时 Web SQLite 库加入 10,000 条未过期的占位记录，没有可用的凭据。仍由两个实际登录的账号发请求。结束时核对 `importPerformance.seededSessions` 和 `remainingSessions` 均为 10,000。对比同一 Core、同一数据库后端时，分别带和不带该选项各运行三次，取每档每轮 P95 的中位数。用 `byRoute.detail.p95` 看单个任务的进度读取，用 `latencyMs.p95` 看混合读取。用 `stages` 首次出现 `done` 的时点估算确认后的完成时间，采样间隔会影响精度。

[Web 会话检查](../web/lib/auth/session.ts)此前每次交互读取都扫描整张表来清理过期记录。现在同一连接在一次成功清理后的一秒内跳过重复扫描。下一次达到间隔的交互读取会再次清理。当前会话的绝对期限和闲置期限仍逐次检查，任一到期立即拒绝。后台恢复任务只读会话。

2027-01-02 在本地 Apple Silicon、Node.js 22、PostgreSQL Core 和回环 GitLab 上，用同一份 51,000 个对象的仓库对照。两版各完成 18 次导入，分别读取 26,080 和 26,368 次，均无失败。下表为三轮 P95 中位数，单位为毫秒。

| Web 额外会话行 | 并发请求 | 读取范围 | 逐次清理 | 间隔清理 |
|---:|---:|---|---:|---:|
| 10,000 | 8 | 四类混合 | 55.14 | 37.86 |
| 10,000 | 32 | 四类混合 | 198.31 | 127.94 |
| 10,000 | 64 | 四类混合 | 245.96 | 143.44 |
| 10,000 | 64 | 任务详情 | 237.34 | 133.32 |
| 0 | 64 | 四类混合 | 147.40 | 154.57 |

万行表 64 并发时，首次观察到完成的时间中位数从 8.71 秒变为 9.02 秒。该结果显示进度读取延迟下降，尚不能证明导入本身更快。小表混合读取 P95 增加约 4.9%。生产网络、真实会话分布和多个大仓同时导入需要另行测量。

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
