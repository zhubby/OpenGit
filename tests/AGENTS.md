# tests/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- [protocol-compat.sh](protocol-compat.sh) 从固定的 1.17 提交复核描述符并构建服务、og 和 Git 适配器，在独立的临时 SQLite 实例上双向验证当前工作区与基线。需要本地 Git 历史包含该提交。可传入当前版本的 Cargo 构建参数，未执行指定测试时失败。
- journeys.rs 验证 Protocol 契约、单仓用户映射与撤权、旧账号邮箱回填、用户名或邮箱登录、Git 作者关联、个人头像、通知邮箱和个人主页资料设置、本人语言偏好、账号密码和 opengit:// 传输，在服务端空 PATH 下验证引用策略、合并队列、协作、受限仓库导入、TLS 导入进程与 LFS、历史导入、定时维护、指标导出、按仓写入、在线备份、单仓及跨引擎恢复。
- [performance.py](performance.py) 采集双数据库的 RPC、代码、流和 Git 分位数、资源、锁等待与查询计划。[check-performance.py](check-performance.py) 核对五轮成对样本并拒绝明显退化，运行方法见[负载指南](../docs/load.md)。
- [scenarios/](scenarios/AGENTS.md) 复用服务测试入口验证服务端 Webhook 投递、符号检索与增量索引、四仓搜索基准、压力、重启回读与异常场景。

[PROTOCOL]: Update this header on change, then check AGENTS.md
