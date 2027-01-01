# OpenGit Go SDK

模块 `github.com/zhubby/OpenGit/sdk/go` 使用 Go 1.25 或更高版本。根包 `opengit` 提供连接和请求身份管理，`opengit/v1` 包提供完整的消息类型、gRPC 客户端和服务端接口。使用者无需安装 Rust、protoc 或生成器。

## 引用与版本

SDK 使用独立的子目录标签。首版目标为 `sdk/go/v0.1.0`。该标签推送后，消费项目可执行 `go get github.com/zhubby/OpenGit/sdk/go@v0.1.0`。开发时可以从消费项目所在目录用临时 Go 模块组合同时加载本项目的 `sdk/go` 与消费模块，避免把本机路径写入依赖清单。

SDK 版本和服务端版本分别维护。使用 `GetTokenIdentity`、`GetCapabilities`、实例指纹、`OperationReceipt.result_type` 和 `ReadCode` 的 `resolve` 动作时，需要支持这些接口的 OpenGit 1.7 开发版或兼容服务。对缺少所需能力的实例应停止操作。

## 受信平台用户映射

接入 CodeHub 时先核验 TLS、实例指纹和服务身份，用 `GetSiteIntegration` 固定站点标识并检查 `GetEmployeeIdMatching()` 为真。无需仓库即可调用 `ResolveSiteUser`，以 `SiteUserRequest.EmployeeId` 提交受管工号。工号与用户名一致即可自动关联，返回 `match_type = employee_id`。工号和可信邮箱指向不同账号时，由管理员核实后调用 `BindSiteUser`。项目接入后用 `SyncProjectMember` 设置成员角色，按每次操作的最小权限调用 `ExchangeUserToken`。将返回的短期凭据通过 `opengit.WithToken` 绑定到独立请求上下文，核对登录名、仓库、角色、授权和到期时间。不要缓存用户凭据或将平台令牌作为用户请求的备用身份。仅支持站点管理协议，详见[站点用户映射](../../docs/auth.md#codehub-站点用户映射)。

使用 Git 流时在首帧选择协议。双向会话保持 `Stateless` 和 `Advertise` 为 false。Smart HTTP 的引用发现同时设置两个字段，传送请求时只设置 `Stateless`。收到 Ready 后再传送 Git 内容。HTTP 的服务名前缀由网关写入。映射身份只能快进更新已有分支，不能覆盖已有标签。

## 查询当前令牌身份

传入形如 `git.example.org:8443` 的 gRPC 地址、已核实的实例指纹和来自凭据存储的令牌。客户端默认使用系统根证书和 TLS。建立客户端后，首次 RPC 才会尝试连接。

```go
package example

import (
    "context"
    "errors"
    "time"

    opengit "github.com/zhubby/OpenGit/sdk/go"
    v1 "github.com/zhubby/OpenGit/sdk/go/opengit/v1"
)

func Login(ctx context.Context, target, fingerprint, token string) (string, error) {
    client, err := opengit.NewClient(target)
    if err != nil {
        return "", err
    }
    defer client.Close()
    ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
    defer cancel()
    health, err := client.Health(ctx, &v1.Empty{})
    if err != nil {
        return "", err
    }
    if !health.Ready || fingerprint == "" || health.InstanceFingerprint != fingerprint {
        return "", errors.New("OpenGit instance unavailable or unexpected")
    }
    auth, err := opengit.WithToken(ctx, token)
    if err != nil {
        return "", err
    }
    id, err := client.GetTokenIdentity(auth, &v1.Empty{})
    if err != nil {
        return "", err
    }
    if id.InstanceFingerprint != fingerprint {
        return "", errors.New("OpenGit instance changed")
    }
    if id.TokenStatus != "active" {
        return "", errors.New("OpenGit token is inactive or status is unavailable")
    }
    return id.Login, nil
}
```

连接可并发复用。每次调用从干净的上下文创建授权上下文。WithToken 会替换出站 authorization，保留其他元数据。不要转发不可信的元数据，勿记录令牌。Health 应使用未携带凭据的上下文。私有 CA 可通过 `grpc.WithTransportCredentials` 传入，保留主机名验证。已有连接可直接传给 `v1.NewOpenGitClient`，由调用方负责关闭。

## 协议投影和调用结果

仓库操作先用 `client.GetCapabilities(auth, &v1.CapabilityQuery{Repo: "alice/demo"})` 核对协议版本、实例指纹、返回的仓库 ID 和操作所需的能力。能力缺失或 RPC 返回 `Unimplemented` 时停止依赖它的操作，权限由服务端逐次校验。

Go 生成消息使用 `int64`、`uint64` 和 `[]byte`。使用 `google.golang.org/protobuf/encoding/protojson` 转换 JSON，64 位整数保留十进制字符串，bytes 使用 Base64。事件的 `created` 为 UTC Unix 秒，监控的 `sampled_unix_nano` 为纳秒。读取 `ReadRaw` 流时先校验首帧元数据，再逐块读取原始字节，确认长度与正常结束。

用 `grpc.Header(&header)` 和 `grpc.Trailer(&trailer)` 接收响应元数据。按 `status.Code(err)` 判断错误，用 `x-request-id` 关联日志。旧服务可能不返回 `x-opengit-retryable`，缺失时不能据此推断写入尚未提交。写入结果不确定时，使用同一令牌、方法和键查询 `GetOperationReceipt`，核对 `result_type` 后用 `proto.Unmarshal` 读取 `result`。示例见 [Core 联调](core_test.go)。

## 系统运行参数

使用完整的实例管理员个人令牌调用 `GetSystemSettings`，在返回值上调整所需字段并保留 `Revision`，再将完整配置传给 `UpdateSystemSettings`。保存成功后使用响应中的新版本。遇到版本冲突或提交结果不明时，重新读取配置并核对差异，避免覆盖其他管理员的修改。传输等待时间 `TransferWaitMs` 使用毫秒，实时事件重试间隔 `RetrySeconds` 使用秒。

新增的 `VerifyIntervalSeconds`、`GcIntervalSeconds`、`RefRetentionDays` 和 `MinFreeBytes` 使用可选字段，省略时保留当前值。将巡检或回收周期显式设为 0 可关闭对应计划。

保存时 `RequestsPerMinute` 可设为 60 至 10,000,000，设为 0 可关闭通用请求限频。登录等独立的安全限制继续生效。首次保存前可能读到旧环境变量指定的 1 至 59，提交时需调整为上述有效值。

Web 事件流通过 `GetEventStreamLimits` 单独读取每进程上游订阅数、浏览器连接数和重试间隔。读取限额不会授予查看仓库事件的权限。

## 维护协议

在 OpenGit 仓库根目录执行以下命令。生成工具固定为 protoc 25.3、protoc-gen-go v1.31.0 和 protoc-gen-go-grpc v1.5.1。可用环境变量 `PROTOC` 选择 protoc 的绝对路径。

```sh
bash sdk/go/generate.sh
bash sdk/go/generate.sh --check
(cd sdk/go && go test -mod=readonly ./...)
```

验证 Go 客户端与当前 Rust 服务时，在仓库根目录运行以下命令。联调测试使用独立的 SQLite 临时目录和回环端口。使用自定义编译目录时，通过环境变量 `OPENGIT_TEST_BINARY` 指定服务可执行文件的绝对路径。

```sh
cargo build --locked --bin opengit
(cd sdk/go && go test -count=1 -mod=readonly -tags=integration ./...)
```

生成器读取根目录 `proto/*.proto`，通过命令行映射 Go 包名，保留服务名 `opengit.v1.OpenGit`。将协议与生成文件一起提交。CI 检查缺失、多余或变更的生成文件并运行模块测试。发布时使用新的 `sdk/go/vX.Y.Z` 标签，不要移动已发布标签。
