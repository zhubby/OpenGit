# Odyssey · 仅通过 gRPC 提供代码托管服务

当前实现为 1.0.0，覆盖 M0 至 M2 基础工作流。
验证版本为 Rust 1.100.1、tonic 0.14.10、prost 0.14.6。
rusqlite 0.41.1 内置 SQLite 3.54.1。
Git 验证版本为 2.39.5 与 2.56.1，protoc 为 25.3。

## 项目地图

- [src/](src/AGENTS.md) 实现服务、客户端库和 Git 适配器。
- [proto/](proto/AGENTS.md) 定义唯一对外协议。
- [migrations/](migrations/AGENTS.md) 提供两个有序 SQLite 迁移。
- [tests/](tests/AGENTS.md) 验证真实进程和故障边界。
- [packaging/](packaging/AGENTS.md) 构建离线包和容器。
- [.github/](.github/AGENTS.md) 在 Linux AMD64 和 ARM64 上验证并发布构建产物。
- [docs/](docs/AGENTS.md) 保存架构决策、运维与验收记录。
- [README.md](README.md) 提供首次安装和接入步骤。
- [Cargo.toml](Cargo.toml) 定义构建依赖。Cargo.lock 固定解析结果。
- [build.rs](build.rs) 从协议生成服务端与客户端。
- 从[产品规划](docs/product.md)进入，按[实施计划](docs/plans/2026-12-15-001-feat-odyssey-code-hosting-plan.md)核对交付。

## 维护约定

- 区分规划和已实现能力。只登记已落地的目录。
- 变更前先读当前目录的地图和目标文件头。
- 业务文件头用中文说明 INPUT、OUTPUT、POS 和 PROTOCOL。
- 改动后依次核对文件头、目录地图和项目地图。
- 单文件以 800 行为上限。按职责拆分过长文件。

[PROTOCOL]: Update this header on change, then check AGENTS.md
