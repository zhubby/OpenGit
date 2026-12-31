# sdk/go/
> Parent: [../AGENTS.md](../AGENTS.md)

- client.go 提供默认 TLS 连接、按请求绑定令牌和关闭连接的入口。client_test.go 验证证书、身份隔离与关闭。
- protocol_test.go 验证 64 位整数、时间和 bytes 的 ProtoJSON 往返。core_test.go 通过 integration 构建标签启动隔离的 Rust 服务，跨语言验证元数据、身份、能力、幂等回执和 Raw 流。
- opengit/v1/ 保存完整的 Protobuf 消息和 gRPC 生成代码，含 ResolveMappedUser 和 ExchangeMappedToken 单仓委托、仓库摘要中的 Fork 上游 ID、ListIssueAssignees 分页、标签存在性检查、ListEvents 最新一页查询、ReadCode 与版本比较的作者账号映射、SearchSymbols 和索引管理、头像、账号邮箱与通知邮箱、组织通知和平台任务绑定。协议变更只编辑仓库根目录的 proto/，通过 generate.sh 重新生成并用 --check 核对。
- go.mod 和 go.sum 固定独立模块的依赖。README.md 说明使用、生成、测试和标签约定。

[PROTOCOL]: Update this header on change, then check AGENTS.md
