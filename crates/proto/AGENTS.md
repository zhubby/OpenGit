# crates/proto/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- Cargo.toml 声明 Protobuf 协议与描述符 依赖。
- build.rs 从主协议及导入的消息模块生成 Rust 和描述符，配置历史记录的 JSON 解码，兼容旧事件查询、仓库摘要与工作项的单人指派数据。
- [src/](src/AGENTS.md) 实现Protobuf 协议与描述符。

[PROTOCOL]: Update this header on change, then check AGENTS.md
