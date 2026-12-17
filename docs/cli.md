<!--
[INPUT]: og、OpenGit gRPC 端点、个人访问令牌与可选 Git 客户端。
[OUTPUT]: 登录、托管、评审、发布、镜像、外部通知和管理示例。
[POS]: 命令行用户入口。协议字段以 opengit.proto 为准。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# og 命令行客户端

在离线包中把 `bin` 加入 PATH。源码构建在项目根目录执行。管理命令直接连接 gRPC。克隆、镜像与本地仓库推断需要客户端 Git。使用 `opengit://` 时还需要同目录或 PATH 中的 `git-remote-opengit`。

```sh
cargo build --locked --release --bin og --bin git-remote-opengit
export PATH="$PWD/target/release:$PATH"
og --help
og mr create --help
```

## 登录与配置

指定 gRPC 主机和端口。默认使用 TLS。私有 CA 使用 `--ca /path/to/ca.pem`。本机调试可用 `--host 127.0.0.1:50051 --plaintext`。仅回环 IP 支持明文。

```sh
og health --host git.example.com:50051
og auth login --host git.example.com:50051 --with-token < /secure/token
og auth status
```

只在初始化新实例时运行 `og auth activate alice --host git.example.com:50051 < /secure/bootstrap`。也可同时设置 OPENGIT_HOST 和 OPENGIT_BOOTSTRAP。首次激活和接受邀请自动登录。管理员创建邀请时指定一个不存在的文件。经安全渠道交付邀请码，由受邀人执行第二条命令。

```sh
og auth invite bob --output /secure/bob.invite
og auth accept-invite bob --host git.example.com:50051 < /secure/bob.invite
```

- 登录文件默认在 `$XDG_CONFIG_HOME/opengit/session.json`。未设置时使用 `$HOME/.config/opengit/session.json`。可用绝对路径 OPENGIT_CONFIG_DIR 隔离账号。每个目录保存一条登录记录。
- 令牌以明文写入权限为 0600 的文件。登录成功后原子替换。登录失败保留上次凭证。不要把该文件放入仓库。运行 `og auth logout` 仅删除本地记录。服务端令牌仍有效。
- 自动化任务同时注入 OPENGIT_HOST 和 OPENGIT_TOKEN，直接运行命令即可。环境令牌优先于本地记录。地址必须完全匹配。使用 OPENGIT_CA 指定 CA，OPENGIT_PLAINTEXT=1 仅供本机测试。
- og 启动 Git 时移除 OpenGit 令牌、激活密钥、恢复令牌和数据库连接配置。使用环境令牌访问同主机 `opengit://` 时，Git 和适配器继承本次登录令牌。只使用受信任的 Git 和客户端配置。
- `--json` 输出结构化结果，列表为数组。诊断写到标准错误。成功返回 0，一般错误返回 1，参数错误返回 2，服务端拒绝身份验证返回 4。

## 仓库与组织

```sh
og org create acme
og org rename acme platform
og org delete platform --yes
og org add-member acme bob
og org members acme
og repo create acme/demo --add-readme --clone
cd demo
og repo view
og repo grant bob --role write
og repo collaborators
og repo list -L 20 --json
```

默认创建私有仓库。已有仓库可用 `og repo clone acme/demo`。在仓库外用 `-R acme/demo` 指定目标。省略时读取 origin。gRPC 地址比对主机和端口。HTTP(S) 与 SSH 地址比对主机名。远端地址不会更改登录服务器。

- `og repo edit` 修改描述或默认分支。用 `archive` 和 `unarchive` 切换只读状态。
- `og repo grant` 支持 read、triage、write、maintain 和 admin。加 `--team` 指定组织团队。撤销使用 `og repo revoke bob --yes`。
- `og repo delete acme/demo --yes` 软删除仓库。用 `og repo restore acme/demo` 恢复。
- `og ssh-key add ~/.ssh/id_ed25519.pub -t laptop` 登记公钥。用 `og ssh-key list` 查看 ID。用 `og ssh-key delete ID --yes` 撤销。

## 原生克隆、转移和派生

```sh
og repo clone acme/demo via-grpc
og repo clone acme/demo via-https --protocol https --port 8443
og repo clone acme/demo via-ssh --protocol ssh --port 2222
og repo fork alice/demo -R acme/demo
og repo sync -R alice/demo
og repo fork acme/new --template -R acme/demo
```

三种方式都从登录主机获取仓库信息。默认使用 gRPC 适配器。HTTPS 由本地 Git 凭证助手提供用户名和令牌，并可复用登录时指定的私有 CA。SSH 使用当前用户的密钥。可省略示例中的默认端口。普通 Git 客户端可直接克隆 HTTPS 和 SSH 地址。

用 `og repo rename new-name -R acme/demo` 改名。转移仓库时所有者执行 `og repo transfer example -R acme/demo --yes`。接收方执行同一条命令并加 `--accept`，转移会清理原有协作者授权与仓库令牌。

## 代码、提交和分支

以下命令在已克隆仓库内执行，仓库外加 `-R acme/demo`。查看代码默认使用 HEAD，`--revision` 接受分支、标签或可达的完整提交 ID。

```sh
og code refs
og code tree --revision main
og code file README.md -o README.copy
og code blame README.md
og code search OpenGit
og code archive -o source.tar
og commit list --path README.md -L 20
og commit view main
og commit verify main
og compare main topic
og branch list
og branch create topic --from main
og commit create --branch topic --expected "$BASE_SHA" -m "同步文档" --put README.md=README.copy --put docs/intro.md=intro.md
og commit cherry-pick "$CHANGE_SHA" --branch topic --expected "$TIP_SHA"
og commit revert "$CHANGE_SHA" --branch topic --expected "$NEW_TIP_SHA"
```

使用上一条查询或写入结果中的提交 ID 替换示例变量。版本不匹配时需先核对并发写入。一次 `commit create` 可用多组 `--put 仓库路径=本地文件` 和 `--delete 仓库路径`，合并提交可指定 `--mainline` 选择父提交。用 `og branch update topic main --expected "$TIP_SHA"` 更新分支。删除需 `og branch delete topic --expected "$TIP_SHA" --yes`，维护者可用 `og branch deleted` 查看可恢复记录，再执行 `og branch restore refs/heads/topic "$TIP_SHA"`。

```sh
og branch protect 'refs/heads/release/*' --require-mr --approvals 1 --deny-force --deny-delete --resolve-threads
og branch protect 'refs/tags/v*' --signed --deny-delete
og branch rules
og branch unprotect 'refs/heads/release/*' --yes
```

同名规则整条替换，多个匹配规则同时生效。可加 `--push-allow alice,team/dev`、`--merge-allow alice`、`--checks 服务令牌ID/build`、`--merge-checks 服务令牌ID/integration`、`--up-to-date` 或 `--codeowners`。用 `og commit verify refs/tags/v1` 查询附注标签的 SSH 签名。

## Issue 与合并请求

使用 `og issue assign` 替换指派人，`og issue link` 设置关系，`og issue relations` 查看双向关联。参见 [Issue 多人指派、子任务、依赖与跨仓关联](relations.md)。

示例假设首个 Issue 编号为 1，首个 MR 编号为 2。实际操作使用创建结果中的编号。两者共用编号，可以执行 list、view、edit、comment、close 和 reopen。列表默认仅显示打开的条目。用 `--state all` 查看全部。仓库和工作项列表使用 `--after` 加末项的 cursor 或 number 翻页。

```sh
og issue create -t "补充安装步骤" -b "说明离线安装方式"
og issue list --search 安装
og issue comment 1 -b "已开始"
og issue view 1 --comments
git switch -c docs
echo "安装步骤" >> README.md
git commit -am "补充安装步骤"
git push -u origin docs
og mr create -t "更新说明" --closes 1 --reviewer bob
og mr diff 2
og mr checks 2
og mr status 2
```

`og pr` 是 `og mr` 的别名。创建时默认使用当前分支和远端默认分支。也可显式传入 `--head docs --base main`。草稿用 `og mr ready 2` 转为待评审。评审人执行 `og mr review 2 --approve`，也可用 `--request-changes -b 内容`。作者可以评论，不能自批。

维护者执行 `og mr merge 2 --squash`。省略 `--squash` 生成合并提交。用 `--match-head-commit SHA` 限定源提交。服务端同时复核目标提交和准入条件。查看通知用 `og notifications list --unread`，标记已读用 `og notifications read ID`。

跨仓请求用 `og mr create -R acme/demo --source alice/demo --head docs --base main -t 更新说明`。用 `og mr versions 2` 查看评审历史，`og mr diff 2 --version 1` 查看指定版本相对共同祖先的改动。用 `og mr preview 2` 获取待检查的预合并提交。合并方式可显式指定 `--method merge|squash|rebase|ff`。需要等待检查时执行 `og mr merge 2 --method rebase --enqueue`，用 `og mr cancel 2` 取消。

## 版本和附件

```sh
og release create v1.0.0 --draft --title "首次发布"
og release upload v1.0.0 ./build.tar.gz
og release publish v1.0.0
og release list
og release view v1.0.0
og release download v1.0.0 build.tar.gz -o downloaded.tar.gz
```

省略 `--draft` 立即发布。只有草稿允许上传附件。上传和下载均分块传输并核对 SHA-256。下载拒绝覆盖已有文件。省略 view 的标签时查询最新稳定版本。删除版本需要 `og release delete TAG --yes`，保留 Git 标签。

## 管理、令牌和部署密钥

```sh
og admin stats
og admin users --query alice
og admin audit --after 0 -R acme/demo
og admin quota 1073741824 -R acme/demo
og admin verify -R acme/demo
og auth token create build -R acme/demo --role 1 --service --ttl 86400 -o /secure/build.token
og auth token list
og auth token rotate "$TOKEN_ID" --yes -o /secure/build.next
og auth token revoke "$OLD_ID" --yes
og deploy-key add /secure/build.pub -R acme/demo -t builder
og deploy-key list -R acme/demo
og deploy-key delete "$KEY_ID" -R acme/demo --yes
og ssh-key usage
og ssh-key expire "$PERSONAL_KEY_ID" 0
```

管理员用 `og admin disable bob --yes` 禁用账号并撤销凭证，重新启用用 `og admin enable bob`。`stats` 含数据库类型与迁移版本。数据库升级由服务端负责，客户端无需数据库地址或口令。

签发令牌时 `-R` 显式限定仓库。服务令牌必须指定仓库。角色 1 至 5 对应读取、分流、写入、维护和管理。默认角色为 1，默认有效期 90 天，`--ttl` 单位为秒。轮换沿用旧授权，先写新文件再撤销旧令牌，使用新文件更新相关服务配置。轮换和单独撤销是两种操作。部署密钥默认只读，可加 `--writable` 和 `--expires Unix秒数`。个人公钥可更新到期时间，0 表示长期有效。

## 批量导入、导出和镜像

受信客户端使用标准 Git 地址从 GitHub、GitLab、Gitea 等读取分支、标签和 notes。也支持本机仓库的绝对路径。HTTPS 由 Git 凭证助手提供认证，SSH 使用 `ssh://git@主机/组织/项目.git` 形式，禁止直接在地址中写入口令。仅导入 Git 历史，第三方平台工单、附件和 LFS 对象需要另行处理。

```sh
og repo import https://github.com/example/lib.git acme/lib
og repo import-batch imports.json
og repo export lib.git -R acme/lib
og repo export lib.jsonl -R acme/lib --metadata
og repo mirror pull https://github.com/example/lib.git -R acme/lib --state pull.json --interval 900
og repo mirror push ssh://git@git.example.org/acme/lib.git -R acme/lib --state push.json
og task-status pull.json
```

导入会新建私有仓库，自动读取上游默认分支，也可显式指定 `--branch trunk`。示例清单使用独立仓库名。

```json
[
  {"source":"https://gitlab.com/example/api.git","name":"acme/api"},
  {"source":"/srv/legacy/tools.git","name":"acme/tools","branch":"trunk"}
]
```

批量导入返回各项结果，存在失败时退出码非零。若已建仓但推送失败，修复原因后用 `repo mirror pull` 重试。导出默认生成新的裸仓库目录。`--metadata` 另存协作元数据 JSON Lines，附件仅含元数据。完整实例恢复使用服务端备份。

镜像使用临时裸仓库，目标必须支持原子推送。默认仅运行一轮，失败重试两次。用 `--retries` 设置重试次数，`--interval` 指定每轮完成后的等待秒数并保持前台运行。默认拒绝非快进更新并保留目标独有引用。覆盖和删除分别需要 `--force --yes` 和 `--prune --yes`。目标仓库保护规则照常生效。

## Webhook 与邮件

在可访问目标系统的受信主机上启动独立的 `og` 进程。每个任务指定一个独立状态文件和一个仓库。使用仓库范围的只读令牌，仅向有权读取仓库事件的目标投递。

```sh
og webhook https://ci.example.org/events -R acme/demo --secret-file /secure/hook.key --state hook.json
og email --smtp smtp.example.org --from og@example.org --to team@example.org --username og --password-file /secure/smtp --state mail.json -R acme/demo
og task-status hook.json --json
```

Webhook 以 POST 发送原始事件 JSON。`X-OpenGit-Event` 为事件类型，`X-OpenGit-Delivery` 为 `epoch-id`，`X-Hub-Signature-256` 为 `sha256=` 加原始请求体的 HMAC-SHA256 小写十六进制签名。密钥文件至少 16 字节，去掉末尾换行。接收端应使用常量时间比较验证签名并按投递 ID 去重。仅接受 2xx，不跟随跳转，仅回环 IP 可用明文 HTTP。邮件使用隐式 TLS，默认端口 465。两种任务都可用 `--delivery-ca` 指定目标私有 CA。

首次从仓库可读历史开始投递，成功后才推进游标。`--once` 等待并投递一条事件后退出。默认失败后指数退避重试三次，超过 `--retries` 或订阅断开时退出，重启原命令可续读。实例恢复导致 epoch 变化时，先核对接收方记录再使用新的状态文件重放。通知和镜像均保留最近 100 条尝试记录。状态文件绑定登录主机、仓库 ID 与任务目标，只允许单个写入进程。请保存在安全的可写目录内。

## 直接调用 gRPC

```sh
printf '%s' '{"repo":"acme/demo"}' | og api GetRepository --input -
printf '%s' '{"repo":"acme/demo","title":"升级说明"}' | og api CreateIssue -i - --idempotency-key change-123
```

`og api` 按内置 [Protobuf 描述](../proto/opengit.proto) 解析 JSON，直接读取请求内的仓库字段。省略输入时使用空对象。按 Protobuf JSON 规则输出，64 位整数为字符串。需要返回明文凭证的接口请使用专用 `og auth` 命令。流式接口请使用对应的克隆、归档、附件、导出或通知命令。
