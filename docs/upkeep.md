<!--
[INPUT]: 实例管理员个人令牌、服务端间隔配置、监控和维护接口。
[OUTPUT]: 手动巡检与回收、后台任务配置、共享流名额、指标导出和故障排查步骤。
[POS]: 单实例在线运维，停服核验和备份见 operations.md。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 在线巡检、对象回收与监控

使用具有完整权限的实例管理员个人令牌。限定仓库、限定操作范围、降低角色或签发给服务的令牌均不能访问这两个管理接口。服务端无需 Git 可执行文件。1.7 开发版可用 `og admin metrics` [导出 Prometheus 文本或推送 OTLP](metrics.md)。

## 手动执行

先查看磁盘余量和最近维护记录，再巡检。省略 `-R` 会扫描所有登记的仓库，包含归档和软删除仓库。传入 `-R` 时指定当前路径或稳定 ID。

```sh
og admin monitor --json
og admin maintenance -R acme/demo --json
og admin maintenance --json
```

确认备份可以恢复，且磁盘能容纳新包后，再执行回收。未被引用或引用日志保留的对象可能立即丢失。

```sh
og admin maintenance -R acme/demo --gc --yes --json
```

对应的 gRPC 方法为 `GetMonitoring(Empty)` 和 `RunMaintenance(MaintenanceRequest)`。后者默认只巡检，设置 `gc=true` 即授权回收。手动请求等待本轮报告。客户端断开后，已在运行的维护仍可能完成，重试前先查监控和审计。

巡检校验 HEAD、引用、Git 对象图和包摘要，核对评审快照、发布标签、附件和已登记的 LFS 对象。GC 在校验通过后检查空间，过期的回收站引用按保留期清除。服务端重新打包可达对象，保留内部评审引用及现存引用日志指向的对象，清理未登记的 LFS 文件，并再次校验。在线任务只处理已登记的仓库。清理已清除仓库的目录和孤立附件，或核对 SQLite 数据库完整性，请执行[停服维护](operations.md)。

## 定时执行

在服务进程环境中设置间隔。两个计划默认关闭，均接受 0 到 31536000 的整数秒数，0 表示关闭。无效值会阻止服务启动。以下示例每天巡检一次，每周回收一次。

```sh
export OPENGIT_VERIFY_INTERVAL_SECONDS=86400
export OPENGIT_GC_INTERVAL_SECONDS=604800
opengit
```

启动后分别等待一个完整间隔。每个计划从本轮结束起计算下一轮，重启后重新计时。定时任务串行执行，手动任务与定时任务共用一个维护名额。发生冲突时重复请求失败，定时任务将冲突写入服务日志，等待下一次计划。

每仓独立取得数据库写事务。该仓校验和打包期间，其他写入可能等待或超时，建议安排在低峰。已有 Git 会话、归档或访问中的仓库会跳过，维护已取得独占访问权时新访问可能返回 `Unavailable`。出现故障时其他仓库继续执行。

## 查看结果

`og admin monitor --json` 的 `running` 表示当前是否正在维护。`last_verify` 和 `last_gc` 分别保存最近结束的一轮，重启后仍可查询。单仓任务返回稳定的 `repo`，全实例任务的该字段为空。可用 `og admin audit` 查询实例级的 `maintenance.started` 和 `maintenance.finished`，按报告 `id` 对应，`scheduled` 区分手动和自动执行。只有开始记录时，应核查服务日志并重新巡检。

`completed`、`failed`、`skipped` 为成功、失败、跳过的仓库数。手动命令存在失败或跳过时仍输出报告，并以非零状态退出。`issues` 最多列出前 100 项异常，`truncated=true` 时按本轮 ID 在服务日志中查完整记录。时间戳为 Unix 秒，`elapsed_millis` 为处理用时。

| 原因 | 处理 |
|---|---|
| `busy` | 有活动访问，等待会话结束后重试 |
| `pending` | 有未决写入，保留日志，检查引用并按恢复流程核对 |
| `verify` | 检查对象、引用、附件、LFS 或异常文件类型，保留现场 |
| `space` | 除保留空间外，至少预留该仓现有 Git 对象目录的大小。实际新包可能更大 |
| `gc` | 查看服务日志，检查权限、保留包和可用空间，重试前先巡检 |
| `database` | 检查数据库连接和锁等待，恢复后重试 |

## 指标口径

| 字段 | 含义 |
|---|---|
| `requests`、`errors` | 进程启动后已结束的一元管理 RPC 数及其中失败数。含鉴权失败、取消与健康检查，排除后台事务和流式 RPC |
| `active_requests`、`peak_requests` | 正在处理的请求数和并发峰值。查询监控自身计入当前并发 |
| `mean_latency_micros`、`max_latency_micros`、`p95_latency_micros` | 启动后平均、最大处理时长及最近 1024 个已结束请求的 P95，单位为微秒 |
| `uptime_seconds`、`requests_per_second` | 本次进程运行秒数和启动至今的平均每秒请求数。短时吞吐可用两次采样的请求增量除以采样间隔 |
| `active_streams`、`git_in_bytes`、`git_out_bytes` | Git、Raw、归档、Release 与 Issue 附件、LFS 和事件订阅正在占用的共享名额数（最多 8 个），以及本进程 Git 协议累计输入、输出字节 |
| `total_bytes`、`used_bytes`、`free_bytes` | 数据目录所在文件系统的总量、已用量和服务账号可用量，保留空间可能使三者无法直接相加。单独查 OpenGit 数据目录占用可用 `og admin stats` |
