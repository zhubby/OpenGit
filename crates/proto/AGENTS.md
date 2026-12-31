# crates/proto/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- Cargo.toml 声明 Protobuf 协议和描述符依赖。
- opengit-1.17.protoset 是提交 `6a714a95d4eb644fbff2d53aaaf2f8af9c02f6e4` 的只读基线。在该提交根目录用 protoc 25.3 执行 `protoc -I proto --include_imports --descriptor_set_out=crates/proto/opengit-1.17.protoset proto/opengit.proto` 可复现，禁止从当前源码刷新该文件。
- build.rs 从主协议及导入的消息模块生成 Rust 和描述符，配置历史记录的 JSON 解码，兼容缺少撤回标记的旧评审、旧事件查询、缺少只读摘要或 Fork 上游 ID 的仓库、单人指派及无附件字段的工作项和评论。
- [src/](src/AGENTS.md) 实现Protobuf 协议与描述符。

[PROTOCOL]: Update this header on change, then check AGENTS.md
