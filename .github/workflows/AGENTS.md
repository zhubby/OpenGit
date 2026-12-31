# .github/workflows/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- go-sdk.yml 在协议、SDK 或工作流变更及独立的 `sdk/go/v*` 标签推送时，用固定版本工具核对生成文件并运行独立模块测试。
- ci.yml 的 Linux AMD64 任务获取 Git 历史，核对 1.17 基线描述符并双向运行 CLI、Git 与协作流程。Web 集成任务用已校验的离线包运行 Go SDK 与真实服务的联调。
- ci.yml 的 Web 与真实集成任务共用 mdBook 构建步骤，校验工具摘要、章节覆盖、站内链接和资源。手册随 Web 镜像构建，供管理员访问，不单独上传。
- ci.yml 在两个原生 Linux 运行器检查元数据短压延迟和重启回读，测试离线包、归档脚本权限与语法、容器、Compose 启动、备份与 Helm 渲染。版本标签核对镜像提交和版本、双平台清单与 latest 摘要，发布 GHCR 镜像、离线包、独立 Protobuf 文件和账号邮箱升级顺序、格式 29 兼容性与回退提示。
- Web 任务验证类型、Lint、双语词典与 ICU 参数、生产构建、探针故障、三个视口的 fixture 回归、独立 Chromium/Firefox/WebKit 与 DPR2 字体检查、容器及 Helm 验收工具的离线安全回归。

- Web live integration 独立任务复用 Linux AMD64 已测试离线包的服务、og、opengit-import 与 git-remote-opengit 二进制，校验包摘要后运行一次性 TLS、私有 GitLab 模拟来源的 Git/LFS/协作历史导入与十五套真实验收。[隔离验收脚本](../../web/scripts/test-integration.mjs)逐套核对文件名和最低用例数，要求至少 145 项、全部通过，且零跳过、零 unexpected 和零 flaky。覆盖真实停服与会话恢复、三视口中英双语键盘与动效矩阵、写入冲突和结果核对、SMTP 回环投递、个人头像与界面偏好、提交历史与差异、仓库 Webhook 管理与签名投递、跨仓保存检索与符号定位、语言偏好与建仓、Issue、MR、组织权限和 Release 下载。标签发布等待该任务，脱敏报告单独保存。此处描述工作流要求，运行结果以对应提交的 CI 记录为准。

[PROTOCOL]: Update this header on change, then check AGENTS.md
