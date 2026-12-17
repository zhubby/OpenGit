<!--
[INPUT]: og、OpenGit gRPC 端点、个人访问令牌与可选 Git 客户端。
[OUTPUT]: 登录、建仓、协作、评审和版本发布示例。
[POS]: 命令行用户入口。协议字段以 opengit.proto 为准。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# og 命令行客户端

在离线包中把 `bin` 加入 PATH。源码构建在项目根目录执行。管理命令直接连接 gRPC。克隆和本地仓库推断需要 Git。克隆还需要同目录或 PATH 中的 `git-remote-opengit`。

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
- 读取本地分支和 origin 时，og 移除 OpenGit 环境令牌、激活密钥和恢复令牌。使用环境令牌克隆时，Git 与适配器继承本次登录令牌。只使用受信任的 Git 和客户端配置。
- `--json` 输出结构化结果，列表为数组。诊断写到标准错误。成功返回 0，一般错误返回 1，参数错误返回 2，服务端拒绝身份验证返回 4。

## 仓库与组织

```sh
og org create acme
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

## Issue 与合并请求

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
