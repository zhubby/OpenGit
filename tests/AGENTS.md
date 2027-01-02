# tests/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- [protocol-compat.sh](protocol-compat.sh) 从固定的 1.17 提交复核描述符并构建服务、og 和 Git 适配器，在独立的临时 SQLite 实例上双向验证当前工作区与基线。需要本地 Git 历史包含该提交。可传入当前版本的 Cargo 构建参数，未执行指定测试时失败。
- journeys.rs 验证资源文件在自定义磁盘目录与 S3 间切换和便携备份、部署端口与证书切换、动态系统限额、维护启停与引用保留、磁盘预留、传输隔离与排队、Protocol 契约、站点用户映射与撤权、旧账号邮箱回填、用户名或邮箱登录、Git 作者关联、个人头像、通知邮箱和个人主页资料设置、本人语言偏好、账号密码和 opengit:// 传输，在服务端空 PATH 下验证引用策略、合并队列、协作、受限仓库导入、TLS 导入进程与 LFS、历史导入、定时维护、指标导出、按仓写入、在线备份、单仓及跨引擎恢复。
- [import-fetch.py](import-fetch.py) 交替测量新旧导入进程的首次预检、Git 引用公告与抓取耗时，核对多引用仓库的响应字节、v2 公告前缀、来源忽略前缀和 v0 回退，见[Git 来源抓取](../docs/load.md#git-来源抓取)。与重试测试共用[回环 Git HTTP 环境](import_support.py)、固定历史和独立快照统计。
- [import-retry.py](import-retry.py) 比较真实导入进程遇到 LFS 503、抓取期间引用变化后的重试耗时、传输字节与对象完整性，见[预检重试](../docs/load.md#大仓预检重试)。[`--first-lfs`](../docs/load.md#大仓首次导入) 从空目录预检 40 个 LFS 对象，核对两批下载的并发峰值、逐对象授权与内容、失败及取消清理。
- [performance.py](performance.py) 采集双数据库的 RPC、代码、流和 Git 分位数、资源、锁等待与查询计划。[check-performance.py](check-performance.py) 核对五轮成对样本及限频模式并拒绝明显退化，运行方法见[负载指南](../docs/load.md)。
- [scenarios/](scenarios/AGENTS.md) 复用服务测试入口验证服务端 Webhook 投递、符号检索与增量索引、四仓搜索基准、压力、重启回读与异常场景。

- [soak.py](soak.py) 在双库独立实例持续验证 Git、检索、议题、附件、事件续读和重启回读。[check-soak.py](check-soak.py) 离线核对两库 Core 与浏览器 SSE 的构建、时长、回读和资源回收。[linux-budget.sh](linux-budget.sh) 在本机架构的隔离容器中验证两核、2 GiB 预算。

[PROTOCOL]: Update this header on change, then check AGENTS.md
