# crates/proto/src/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- lib.rs 导出 opengit.v1.OpenGit 生成代码、描述符和基础指标格式。
- compatibility.rs 用 1.17 描述符核对已有消息、字段、枚举、公开导入和 RPC 流式签名，允许追加定义，另回归格式 28 缺少附件字段的工作项和评论的 JSON 读取。
- metrics.rs 维护服务端和 og 共用的固定 Prometheus 指标白名单与文本渲染，活跃流统计包含事件订阅与传输。

[PROTOCOL]: Update this header on change, then check AGENTS.md
