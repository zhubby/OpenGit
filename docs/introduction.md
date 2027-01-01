<!--
[INPUT]: OpenGit 使用、部署、迁移与验收指南。
[OUTPUT]: 1.18.6 使用指南、格式 36 升级与实例维护入口。
[POS]: mdBook 首页，版本范围与项目 README 保持一致。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# OpenGit 使用与运维指南

OpenGit 是一个自托管的 Git 服务。你可以在网页上管理仓库、跟踪 Issue 和评审代码，用 Git 通过 SSH 或 HTTPS 同步提交，也可以用 `og` 或 gRPC 执行自动化任务。

本手册适用于 [OpenGit 1.18.6](https://github.com/zhubby/OpenGit/releases/tag/v1.18.6)。升级前请先阅读[格式 36 的备份与回退要求](deploy.md#1186-升级与回退)。使用旧单仓委托的集成需要改用[站点用户映射](auth.md#codehub-站点用户映射)并重新授权。

本版修复了[在线备份](operations.md#在线备份)在引用提交后可能被误拒绝的问题，并延长了 [PostgreSQL 迁移语句的时限](database.md#升级当前实例)。旧版可查阅 [1.18.5 手册](https://github.com/zhubby/OpenGit/tree/v1.18.5/docs)、 [1.14.11 手册](https://github.com/zhubby/OpenGit/tree/v1.14.11/docs)和 [1.6.1 手册](https://github.com/zhubby/OpenGit/tree/v1.6.1/docs)。

## 第一个仓库

1. 已有实例时，先[登录账号](auth.md)，再[配置 og](cli.md#登录与配置)。想在本机试用，可按[快速入门](../README.md#quick-start)启动临时实例。
2. [新建仓库](cli.md#仓库与组织)，或[从 GitHub、GitLab 导入](imports.md)。导入前可以预检分支、标签和大文件。
3. [登记 SSH 公钥](auth.md#个人-ssh-密钥)，选择[克隆方式](cli.md#原生克隆转移和派生)，然后用熟悉的 Git 命令提交和推送。

## 按任务查阅

| 我想做什么 | 相关章节 |
| --- | --- |
| 安排开发工作 | [指派 Issue](relations.md) · [规划迭代](projects.md) · [搜索代码](discovery.md) |
| 评审并合并代码 | [查看评审历史](reviews.md) · [保护分支](policy.md#分支与标签) · [管理合并队列](queue.md) |
| 接入自动化工具 | [配置 Webhook](webhooks.md) · [调用 gRPC](cli.md#直接调用-grpc) · [核对接口约定](compatibility.md) |
| 部署团队实例 | [Docker Compose](deploy.md#docker-compose) · [Helm](deploy.md#helm) · [数据库与升级](database.md) |
| 保护和恢复数据 | [在线备份](operations.md#在线备份) · [加密归档](archive.md) · [恢复单个仓库](restore-repo.md) |

> **首次部署**　开放远程访问前请启用 TLS，并更换[初始管理员密码](auth.md#初始管理员)。

## 核对实现范围

查看[技术设计](architecture.md)了解服务边界。历史计划保留了当时的目标和取舍，实际验证过的环境、版本与限制见[验收记录](validation.md)。
