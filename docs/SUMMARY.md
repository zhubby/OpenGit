# 目录

<!--
[INPUT]: docs 下的指南、设计、验收记录和实施计划。
[OUTPUT]: OpenGit 手册的章节导航和阅读顺序，含集群导入验收。
[POS]: mdBook 目录，新增正文时在对应分区登记。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

[从这里开始](introduction.md)

# 入门

- [登录、注册与 SSH 密钥](auth.md)
- [og 命令行](cli.md)
- [组织管理](org.md)

# 仓库与协作

- [Git LFS 大文件](lfs.md)
- [Issue 指派与关联](relations.md)
- [项目看板与迭代](projects.md)
- [合并请求与评审历史](reviews.md)
- [仓库保护与合并检查](policy.md)
- [合并队列](queue.md)
- [跨仓检索与版本比较](discovery.md)
- [讨论区](forum.md)
- [仓库 Wiki](wiki.md)

# 迁移与集成

- [从 GitHub 和 GitLab 导入](imports.md)
- [导入协作历史](history.md)
- [镜像与批量导出](mirrors.md)
- [Webhook 配置与投递](webhooks.md)

# 部署与运维

- [Docker Compose 与 Helm](deploy.md)
- [数据库与应用目录](database.md)
- [安装、备份与恢复](operations.md)
- [定时加密归档](archive.md)
- [恢复单个仓库](restore-repo.md)
- [在线巡检与对象回收](upkeep.md)
- [导出运行指标](metrics.md)
- [PostgreSQL 按仓写入](concurrency.md)
- [负载与大仓库传输](load.md)

# 架构与接口

- [技术设计](architecture.md)
- [接口与兼容性](compatibility.md)
- [Protocol 契约与兼容矩阵](protocol-matrix.md)
- [Web 正式路由规范](web-routes.md)
- [产品规划](product.md)

# 部署与验收记录

- [默认集群环境](cluster.md)
  - [GitLab 导入与文件预览修复](cluster-gitlab.md)
- [发布前代码审查](review.md)
- [验收记录](validation.md)

# 历史实施计划

- [OpenGit 项目实施](plans/2026-12-15-001-feat-opengit-code-hosting-plan.md)
- [Web 前端](plans/2026-12-18-002-feat-opengit-web-frontend-plan.md)
- [Web 前端计划审查](plans/2026-12-18-002-feat-opengit-web-frontend-review.md)
- [双语与点阵字体](plans/2026-12-20-003-feat-web-i18n-pixel-fonts-plan.md)
- [Web 协作工作流](plans/2026-12-20-004-feat-web-collaboration-workflows-plan.md)
- [GitHub 与 GitLab 仓库导入](plans/2026-12-21-005-feat-github-gitlab-import-plan.md)
- [个人主页工作台与公开个人资料](plans/2026-12-24-006-feat-personal-home-workbench-plan.md)
- [搜索重构](plans/2026-12-24-007-feat-search-refactor-plan.md)
- [账号安全、代码协作与轻量自托管](plans/2026-12-30-008-feat-account-security-selfhost-plan.md)
- [OpenGit 1.18 稳定版](plans/2026-12-31-009-feat-opengit-1-18-stability-plan.md)
