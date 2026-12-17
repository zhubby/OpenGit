<!--
[INPUT]: PostgreSQL 或 SQLite、独立数据目录与版本化迁移。
[OUTPUT]: 新建、原地升级、备份和跨数据库切换流程。
[POS]: 裸机和部署模板共用的持久化契约。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 数据库与应用目录

单机快速部署沿用默认配置。设置 `OPENGIT_DATA=/srv/opengit/data` 和 `OPENGIT_DATABASE=sqlite` 后启动，首次激活按 [README](../README.md) 操作。目录内的 `meta.db`、WAL、仓库、LFS、附件、写入日志和启用 SSH 后的主机密钥共同构成实例。停服后可把整个目录搬到另一块本地磁盘，保留权限并更新路径。运行时单独复制主数据库文件可能漏掉已提交事务。

正式部署使用专用 PostgreSQL 数据库，测试覆盖 PostgreSQL 17。服务账号需要在 public 模式创建和修改表、索引和序列。应用仍然需要有可靠文件锁和原子改名能力的持久卷。每个数据库只对应一个卷、一个写服务。服务在卷内保存 `postgres.id` 并和数据库记录对照。连接失败、卷不匹配或两种配置混用时拒绝操作。

```sh
export OPENGIT_DATA=/srv/opengit/data
export OPENGIT_DATABASE=postgres
export OPENGIT_DATABASE_URL_FILE=/run/secrets/database.url
export OPENGIT_DATABASE_CA=/run/secrets/database-ca.crt
opengit
```

连接串文件和 `OPENGIT_DATABASE_URL` 只能选一种。默认验证服务器证书，未指定 CA 时使用系统根证书。仅在本机隔离的 Unix 套接字测试中使用 `sslmode=disable`。容器参数见[部署指南](deploy.md)。通过 `og health --json` 查看 database 和 schema_version。

## 升级当前实例

1. 用当前版本停服备份，保留旧二进制和完整原卷。在 PostgreSQL 模式同时保留数据库备份。
2. 保持原数据路径、数据库连接和凭证，使用新二进制执行 `opengit migrate`，再执行 `opengit verify`。启动服务也会在监听前自动迁移。
3. 检查 Health、登录、拉取、MR、附件和权限。需要回退时把旧版本和匹配的整套备份一起恢复到隔离环境，核验后再切换。

从 OpenGit 格式 1 起按顺序应用脚本。同一数据库事务记录版本、脚本 SHA-256 和应用时间。重复运行跳过已经完成的步骤。遇到未来版本、断档、摘要不匹配或其他应用格式时停止。SQL 失败会回滚，本次回填新增的 Git 保护引用可以在重试时重建。历史 MR 只能从仍存在并具有共同祖先的分支回填当时可见的快照。

后续版本在迁移列表末尾追加脚本，保留已发布的基线和历史文件原始字节。新增持久表或字段要同步快照字段清单，运行已有实例升级、回滚重试和双向恢复测试。`sh packaging/check-postgres.sh` 由非 root 用户在有 pg_config、initdb、Git LFS 和 Rust 工具链的机器上运行。

## 切换数据库

从 SQLite 迁到 PostgreSQL 或反向迁移都使用同一便携快照。不要直接切换原卷的数据库参数。

1. 在源实例配置下停服，运行 `opengit verify` 和 `opengit backup /backup/opengit-01`。备份路径须不存在且位于源目录之外。妥善保护快照，另行保管 SSH 主机密钥。
2. 在目标环境配置新引擎。PostgreSQL 使用空数据库。SQLite 清除所有 PostgreSQL URL 配置。指定尚不存在的目标目录，通过密钥管理器注入至少 32 字节的 `OPENGIT_RECOVERY_TOKEN`。
3. 执行 `opengit restore /backup/opengit-01` 和 `opengit verify`。快照的元数据为 SQLite 格式，恢复会核对摘要和对象图，再导入目标数据库。旧令牌、邀请和登记公钥失效。恢复账号使用有效期一天的恢复令牌。
4. 先以回环地址启动，核对授权并重新签发凭证。停服执行 `opengit allow-remote` 后再恢复正式监听。原卷和数据库保留到新实例验收完成。
