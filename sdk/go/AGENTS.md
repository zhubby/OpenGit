# sdk/go/
> Parent: [../AGENTS.md](../AGENTS.md)

- client.go 提供默认 TLS 连接、按请求绑定令牌和关闭连接的入口。client_test.go 验证证书、身份隔离与关闭。
- protocol_test.go 验证 64 位整数、系统配置版本、资源文件路径和登记数、时间和 bytes 的 ProtoJSON 往返。core_test.go 通过 integration 构建标签启动隔离的 Rust 服务，跨语言验证元数据、身份、系统运行参数更新与冲突、事件流限额、能力、工号自动映射、用户写入与撤销、幂等回执和 Raw 流。
- opengit/v1/ 保存完整的 Protobuf 消息和 gRPC 生成代码，含站点接入、工号与邮箱匹配、用户映射与成员同步、仓库摘要中的 Fork 上游 ID、ListIssueAssignees 分页、标签存在性检查、ListEvents 最新一页查询、ReadCode 与版本比较的作者账号映射、SearchSymbols 和索引管理、头像、账号邮箱与通知邮箱、系统邮箱测试邮件、管理员创建用户、分配角色与删除用户、管理员专用用户邮箱目录、组织资料、仓库管理与回收站、项目管理、资源文件存储的本地目录、S3 配置与读写测试、部署配置读写与运行快照、带版本的系统运行参数、Web 事件流限额查询、组织通知和平台任务绑定。协议变更只编辑仓库根目录的 proto/，通过 generate.sh 重新生成并用 --check 核对。
- go.mod 和 go.sum 固定独立模块的依赖。README.md 说明使用、生成、测试和标签约定。

[PROTOCOL]: Update this header on change, then check AGENTS.md
