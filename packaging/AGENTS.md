# packaging/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- [mdbook.py](mdbook.py) 在渲染 HTML 前处理书外源码链接、计划元数据与离线流程图，保留原始 Markdown。
- [check-mdbook.py](check-mdbook.py) 在构建后检查手册章节覆盖、链接、锚点和静态资源。
- Containerfile 使用预编译产物创建无 Git 的非特权容器。
- Containerfile.import 单独打包导入进程、Git 和 Git 适配器，使用 UID 1001。
- bundle.sh 汇总 OpenGit 服务、og、独立导入进程、Git 适配器、归档脚本、展开普通与公开导入后的单文件协议、描述符、部署模板和离线使用说明，包含 Go SDK 使用指南、账号密码、仓库导入、默认集群指南、指标 ServiceMonitor 和 Web Chart。根 README 引用的 OpenGit 标志 PNG 和 Web 指南按原路径打包，纳入 SHA-256 校验。
- check-deploy.sh 验证两种模式的 Compose 和 Helm 配置及独立备份卷，验证缺失宿主目录会被拒绝，实测 SQLite 激活、账号邮箱回读、重建与迁移。提供第二个本地 PostgreSQL 镜像参数时同时实测数据库 TLS、卷配对和断连恢复。
- smoke.sh 验证无 Git 依赖、平台、三端口非特权启动、og 健康查询、SIGTERM 与停服校验。
- check-postgres.sh 使用隔离 PostgreSQL 实例验证部署端口与证书重启切换、Webhook 来源在线调整、系统限额持久化与热更新、维护启停、磁盘预留、订阅和传输隔离、协议元数据、事件续读、撤权与过期后的流终态、作者与角色变化后的回执、站点工号与邮箱匹配、冲突和撤销、格式 28 升级与账号邮箱回填、资料与布局的只读事务、本人语言偏好、设置双向恢复及单仓隔离、CLI 激活和账号邮箱设置、账号密码和两个登录入口共享限频、双向恢复后邮箱和用户名登录、按仓写与事件顺序、指标导出、合并队列、CI 令牌轮换、在线备份、单仓恢复、巡检与回收、真实客户端、评论数量与字节分页及逐页撤权、评审历史及旧记录升级、撤回后的合并门槛、幂等回执、变基合并、密钥轮换、镜像、Webhook 客户端重投及服务端投递与双向恢复、导入重试、一次性导入授权、TLS 导入进程与 LFS、无快照评审分页、项目迭代、跨仓检索、个人查询、统一资源保存与兼容、符号检索与增量索引、讨论、Wiki、历史导入和跨引擎恢复。

- opengit-archive.sh 在受信主机调用 og 和 restic，执行加密归档、保留和独立恢复。
- check-archive.py 用临时目录或本机 S3 验证归档、实例隔离、部分上传与恢复。

- [check-candidate.py](check-candidate.py) 核对含测试邮件、账号邮箱目录、用户、组织、仓库与项目管理、资源文件存储、部署配置、系统运行参数和 Web 事件流限额查询的 264 个 RPC 和协议描述符、格式 36 追加迁移、已发布迁移与版本，核验架构、三镜像来源、容器内程序和 Docker 归档，逐项比对离线包中的四个程序及独立协议文件，记录源码、Web 和制品摘要，支持清单复验。

[PROTOCOL]: Update this header on change, then check AGENTS.md
