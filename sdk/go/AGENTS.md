# sdk/go/
> Parent: [../AGENTS.md](../AGENTS.md)

- client.go 提供默认 TLS 连接、按请求绑定令牌和关闭连接的入口。client_test.go 验证证书、身份隔离与关闭。
- opengit/v1/ 保存完整的 Protobuf 消息和 gRPC 生成代码，含 ListEvents 最新一页查询、ReadCode 提交查询说明、SearchSymbols 和索引管理、头像、邮箱、组织通知和平台任务绑定。协议变更只编辑仓库根目录的 proto/，通过 generate.sh 重新生成并用 --check 核对。
- go.mod 和 go.sum 固定独立模块的依赖。README.md 说明使用、生成、测试和标签约定。

[PROTOCOL]: Update this header on change, then check AGENTS.md
