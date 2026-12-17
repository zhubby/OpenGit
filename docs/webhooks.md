<!--
[INPUT]: 仓库范围的 events:read 令牌、接收地址、签名密钥与独立状态文件。
[OUTPUT]: 事件过滤、投递、重试、指定事件重投和接收端去重流程。
[POS]: 受信主机上的 og 客户端消费 gRPC 事件，不要求 OpenGit 服务端访问外网。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# Webhook 过滤与重投

先按 [og 登录指南](cli.md)配置身份。推荐使用仅能读取指定仓库事件的 `events:read` 令牌。接收端必须有权读取这些事件。准备独立的 UTF-8 签名密钥文件，去除末尾换行后至少 16 字节，文件最大 8192 字节。请限制密钥文件与状态目录的访问权限。

## 启动订阅

```sh
og webhook https://ci.example.org/events -R acme/demo \
  --secret-file /secure/hook.key --state build.json \
  --event push --event issue.created --retries 3
```

首次订阅从可见历史开始。每个 `--event` 指定一个区分大小写的完整事件类型，满足其中任意一项就投递。省略时投递所有类型，沿用 1.3 的状态文件。先用 `og api ListEvents` 查看仓库实际使用的事件类型。

```sh
printf '%s' '{"repo":"acme/demo","limit":20}' | og api ListEvents -i -
og task-status build.json --json
```

- 过滤掉的事件直接推进游标，不发送 HTTP 请求，也不产生投递记录。`--once` 等到第一条匹配事件投递成功后退出。
- 每条匹配事件仅在收到 HTTP 2xx 后推进游标。默认在失败后退避重试 3 次，`--retries` 可指定 0 至 10 次。超过次数或订阅断开时以非零状态退出，重启相同命令可续读。
- 状态文件绑定 OpenGit 主机、仓库 ID、目标地址和过滤条件。重复指定同一事件类型或调整参数顺序不会改变绑定。变更范围时请使用新的状态文件，并留意历史事件可能重新送达。
- 同一状态文件仅允许一个进程写入。`og task-status` 可读取当前实例代次 `epoch`、游标 `after` 和最近 100 次投递记录，记录中 `event` 为事件编号。

## 重投单条事件

停止原进程后，沿用相同仓库、目标、过滤条件和状态文件，将示例编号 42 替换成需要重投的事件编号。

```sh
og webhook https://ci.example.org/events -R acme/demo \
  --secret-file /secure/hook.key --state build.json \
  --event push --event issue.created --replay 42
```

客户端按原状态文件的实例代次调用 `ListEvents`，复核读取权限、仓库、完整事件编号和过滤条件。代次已改变、编号不存在或属于其他仓库时拒绝重投。首次订阅尚未收到事件时没有可核对的代次，需要先启动订阅。实例恢复后应先核对接收方记录，再用新的状态文件启动订阅。

重投仅处理指定事件，完成后退出。重投尝试带有 `replay: true`，成功和失败都保留原来的 `after`。随后可不带 `--replay` 重启原进程。如果重投的事件尚未被常规订阅确认，续读时仍会投递它。

## 接收端验证

请求通过 HTTPS POST 发送，明文 HTTP 仅限回环 IP，不跟随重定向。私有 CA 可用 `--delivery-ca` 指定。接收端按收到的原始 JSON 字节验证 `X-Hub-Signature-256`，值为 `sha256=` 加上共享密钥计算的 HMAC-SHA256 小写十六进制摘要，使用常量时间比较。核对 `X-OpenGit-Event` 与正文 `action` 一致，核对 `X-OpenGit-Delivery` 与正文 `epoch-id` 一致。重试与重投沿用同一个投递 ID，请据此去重，在持久接收后再返回 2xx。
