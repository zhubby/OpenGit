<!--
[INPUT]: og、OpenGit gRPC 端点、个人访问令牌与可选 Git 客户端。
[OUTPUT]: 匿名 Health、ProtoJSON、请求标识、登录、账号邮箱、站点凭据期限、托管、代码与符号搜索、项目看板、知识协作、仓库预检与恢复、历史导入、跨仓评审、发布、镜像预演、部署密钥轮换、外部通知、在线备份、队列重试、指标导出和管理示例。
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

只在初始化新实例时运行 `og auth activate alice --email alice@example.com --host git.example.com:50051 < /secure/bootstrap`。也可同时设置 OPENGIT_HOST 和 OPENGIT_BOOTSTRAP。首次激活和接受邀请自动登录。管理员创建邀请时指定一个不存在的文件。经安全渠道交付邀请码，由受邀人执行第二条命令。

```sh
og auth invite bob --output /secure/bob.invite
og auth accept-invite bob --email bob@example.com --host git.example.com:50051 < /secure/bob.invite
```

激活或接受邀请时必须指定唯一的 `--email`。使用本人完整令牌执行 `og auth email` 查看当前邮箱，执行 `og auth email --set bob@example.com` 更换。占位邮箱不参与 Git 提交匹配。更换不会启用通知或为只有令牌的账号设置密码。`og commit list --json` 和 `og commit view --json` 的 `author_logins` 按完整 SHA 返回已匹配的作者账号。

- 登录文件默认在 `$XDG_CONFIG_HOME/opengit/session.json`。未设置时使用 `$HOME/.config/opengit/session.json`。可用绝对路径 OPENGIT_CONFIG_DIR 隔离账号。每个目录保存一条登录记录。
- 令牌以明文写入权限为 0600 的文件。登录成功后原子替换。登录失败保留上次凭证。不要把该文件放入仓库。运行 `og auth logout` 仅删除本地记录。服务端令牌仍有效。
- 自动化任务同时注入 OPENGIT_HOST 和 OPENGIT_TOKEN，直接运行命令即可。环境令牌优先于本地记录。地址必须完全匹配。使用 OPENGIT_CA 指定 CA，OPENGIT_PLAINTEXT=1 仅供本机测试。
- og 启动 Git 时移除 OpenGit 令牌、激活密钥、恢复令牌和数据库连接配置。使用环境令牌访问同主机 `opengit://` 时，Git 和适配器继承本次登录令牌。只使用受信任的 Git 和客户端配置。
- `--json` 输出结构化结果，列表为数组。诊断写到标准错误。服务返回有效的 `x-request-id` 时，gRPC 错误诊断附带 `request_id`，可用于定位请求。成功返回 0，一般错误返回 1，参数错误返回 2，服务端拒绝身份验证返回 4。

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

默认创建私有仓库。使用 `--public` 创建公开仓库，公开仓库允许匿名读取代码、工作项、Wiki 和搜索结果。已有仓库可用 `og repo clone acme/demo`。在仓库外用 `-R acme/demo` 指定目标。省略时读取 origin。gRPC 地址比对主机和端口。HTTP(S) 与 SSH 地址比对主机名。远端地址不会更改登录服务器。

- 组织改名用 `og org rename acme platform`。后续管理命令改用新名称。仅在组织内没有项目、仓库和待处理转移时，才可用 `og org delete platform --yes` 删除。参见[组织管理](org.md)。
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

## 跨仓代码搜索与个人保存查询

`og search run` 在当前可读仓库中搜索，使用 `--repos` 指定一个或多个仓库。跨仓搜索不读取当前 Git 仓库和全局 `-R`。可用 `--revision` 指定分支、标签或提交，用 `--path` 限定文件或目录。

```sh
og search run 初始化 --repos acme/demo,acme/lib --path src -L 20 --json
og search save init 初始化 --repos acme/demo --revision main --path src
og search list -L 20
og search view init
og search rerun init -L 20 --json
og search save init 启动 --repos acme/demo --revision main --path src --version 1
og search delete init --yes
```

保存查询需要完整个人令牌。首次保存返回版本 1。用 `view` 查看条件和版本，更新时传入当前 `--version` 和完整条件。指定的仓库保存为稳定 ID。每次 `rerun` 均按最新权限执行。查询列表用上一页末项名称作为 `--after`。

`run` 和 `rerun` 的 JSON 包含 `hits`、`next`、`truncated`、`incomplete`。当 `truncated` 为真时，保留原查询参数，将 `next` 传给 `--after` 续读。`incomplete` 单独表示扫描未覆盖全部文件。文本模式在标准错误中显示相应提示。详见[代码检索范围与限制](discovery.md)。

`og search symbols` 检索[符号声明](discovery.md#检索符号声明)。位置参数按名称子串匹配，`--name` 按完整名称匹配，二者至少提供一项。可按仓库、声明类型、语言、路径和版本缩小范围。

```sh
og search symbols UserService --repos acme/demo --language rust -L 20 --json
og search symbols --name handle_request --kind function --path src
og search symbols handle --repos acme/demo --revision v2 --json
```

文本输出显示仓库、文件、行号、名称、类型、语言和声明行。JSON 还包含文件 blob ID 和固定到提交的源码链接。出现 `truncated` 时，保留条件并把 `next_cursor` 传给 `--cursor`。出现 `index_lag` 表示部分仓库需要直接检索 Git，`partial` 表示覆盖不完整。

实例管理员可以查看持久索引并提交全量重建任务。状态查询支持单仓或按 rowid 分页列出全部仓库。符号列的 `-` 表示尚未就绪，`0` 表示已经构建且没有提取到声明。JSON 另列 `symbols_ready`、`symbols_partial` 和 `symbols`。重建默认只提交任务，`--wait` 会等待每个任务进入终态。

```sh
og search index status --repo acme/demo --json
og search index status -L 50
og search index rebuild --repo acme/demo --wait
og search index rebuild --all --wait
```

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

跨仓请求用 `og mr create -R acme/demo --source alice/demo --head docs --base main -t 更新说明`。用 `og mr versions 2` 查看评审历史，`og mr diff 2 --version 1` 查看指定版本相对共同祖先的改动。用 `og mr preview 2` 获取待检查的预合并提交。合并方式可显式指定 `--method merge|squash|rebase|ff`。需要等待检查时执行 `og mr merge 2 --method rebase --enqueue`，用 `og mr cancel 2` 取消。队列按入队时间分批轮询，等待审批或合并失败的请求不阻塞后续仓库。1.7 开发版用 `og mr queue -R acme/demo --json` 查看[排队状态](queue.md)，用 `og mr retry 2 -R acme/demo` 提前结束失败退避。

### 跨仓更新与变基合并

在原 Fork 分支推送完补充修改后，先检查要共享的提交和上游当前快照版本。以下例子将本地 `docs` 分支指向的提交发布给上游 MR 2，预期原快照版本为 1。

```sh
og mr versions 2 -R acme/demo
og mr refresh 2 -R acme/demo --version 1 --head "$(git rev-parse docs)"
og mr history 2 -R acme/demo --limit 5
og mr status 2 -R acme/demo --json
```

只有原作者仍能读上游、写原 Fork 时才能更新打开的跨仓 MR。新提交必须与远端源分支当前尖端一致。上游或源分支已变化导致版本或提交不符时，先核对再重试。相同快照不会重复登记。新源提交会退出合并队列，原有审批仅适用于原提交。[评审历史](reviews.md)和版本差异保留。

维护者执行 `og mr merge 2 -R acme/demo --method rebase` 时，可快进的历史直接快进。分叉时沿共同祖先之后的线性历史依次重放，最多 1024 个提交，保留原作者和提交说明。出现冲突、空补丁、非线性历史或超限时不移动目标分支。若有预合并提交检查，需以 `--method merge` 合入已检查的提交。

## 跨仓项目看板

项目使用 `所有者/项目名` 或项目 ID 定位。创建时省略 `--owner` 会归入当前个人账号。个人项目仅所有者可见。组织成员可以查看组织项目，组织所有者可以编辑。看板操作要求未限定仓库和权限范围的完整个人凭证。查看卡片时还会检查对应仓库的读取权限。

下面以 `acme/demo` 中已有的 Issue 1 和 MR 2 为例。新项目默认创建 Todo、In Progress 和 Done 三列，ID 依次为 1、2 和 3。

```sh
og project create launch --owner acme --description "发布计划"
og project list --owner acme --json
og project view acme/launch
og project column list acme/launch
og project column create acme/launch Review
og project item add acme/launch acme/demo 1 --column 1
og project item add acme/launch acme/demo 2 --column 2
og project item list acme/launch --column 2 --json
```

添加其他仓库的工作项时替换仓库路径与编号。卡片 ID 和仓库内的工作项编号各自独立。将最后一条结果中的 `id` 赋给 `CARD_ID` 后，可以移动卡片、修改排序和备注。

```sh
og project item edit acme/launch "$CARD_ID" --column 3 --position 0 --note "已合并"
og project close acme/launch
og project list --owner acme --closed
og project reopen acme/launch
```

翻页时 `project list --after` 使用上一页末项的 `cursor`，`project item list --after` 使用相同筛选条件下末项的 `id`。项目关闭时暂停列、迭代和卡片写入。只有空列能删除。移除卡片或删除项目会保留仓库中的 Issue 和 MR。

### 项目迭代

用 Unix 秒指定开始时间和结束时间，结束时刻不计入迭代。创建后，将结果中的 `id` 赋给 `ITERATION_ID`。编辑时传入最近一次读取的 `version`，可避免覆盖他人的更新。

```sh
og project iteration create acme/launch sprint-1 --start 1798761600 --end 1799971200
og project iteration list acme/launch --json
og project iteration edit acme/launch "$ITERATION_ID" --version 1 --name sprint-01
og project item edit acme/launch "$CARD_ID" --iteration "$ITERATION_ID"
og project item list acme/launch --iteration "$ITERATION_ID"
og project item edit acme/launch "$CARD_ID" --iteration 0
og project item list acme/launch --iteration 0
og project iteration delete acme/launch "$ITERATION_ID" --yes
```

`project item add` 也可直接指定 `--iteration`。编辑时省略它会保留原安排，传 0 取消安排。列表省略该选项时包含所有迭代及未安排的卡片，传 0 只显示未安排的卡片。仍有关联卡片的迭代无法删除。

## 讨论和 Wiki

```sh
og discussion create -t "如何恢复备份？" -b "需要核对哪些内容？" -R acme/demo
og discussion list --search 备份 -R acme/demo
og wiki put 运维/备份 -t 备份指南 --file guide.md -R acme/demo
og wiki export wiki-copy -R acme/demo
```

[讨论区](forum.md)支持分类、回复、采纳答案和关闭重开。[Wiki](wiki.md)保留全部修订，更新和恢复须提供当前版本。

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
og admin monitor --json
og admin maintenance -R acme/demo --json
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
og deploy-key rotate "$KEY_ID" /secure/next.pub -R acme/demo --yes
# 单独撤销时使用要撤销的当前 ID
og deploy-key delete "$KEY_ID" -R acme/demo --yes
og ssh-key usage
og ssh-key expire "$PERSONAL_KEY_ID" 0
```

服务端启用独立备份目录后，用完整实例管理员令牌执行 `og admin backup daily-01 --json`。记录返回的名称、时间和清单摘要。快照保存在服务器上，详见[在线备份](operations.md#在线备份)。[单仓恢复](restore-repo.md)在已停服的实例本机执行。

实例管理员可执行[在线巡检、对象回收与监控](upkeep.md)。1.7 开发版可用 `og admin metrics` [导出指标](metrics.md)，在备份主机执行[加密归档与恢复](archive.md)。管理员用 `og admin disable bob --yes` 禁用账号并撤销凭证，重新启用用 `og admin enable bob`。`stats` 含数据库类型与迁移版本。数据库升级由服务端负责，客户端无需数据库地址或口令。

签发仓库服务令牌时使用 `-R` 限定仓库。角色 1 至 5 对应读取、分流、写入、维护和管理。默认角色为 1，默认有效期 90 天，`--ttl` 单位为秒。

[站点管理凭据](auth.md#codehub-站点用户映射)不绑定仓库。实例管理员可在 `og auth token create` 或 `og auth token rotate` 时指定 `--permanent`，与 `--ttl` 互斥。轮换时省略这两个参数会签发默认 90 天的凭据。个人令牌和仓库服务令牌不能使用 `--permanent`。

轮换沿用旧授权，先写新文件再撤销旧令牌，使用新文件更新相关服务配置。轮换服务令牌请同时升级服务和 og 至 1.6.1 或更高版本。轮换成功后，仓库和引用规则中的必需检查改用新签发人。更新 CI 配置并重跑检查，详见[保护策略](policy.md)。单独撤销不会改写规则。部署密钥默认只读，可加 `--writable` 和 `--expires Unix秒数`。个人公钥可更新到期时间，0 表示长期有效。

## 批量导入、导出和镜像

受信客户端使用标准 Git 地址从 GitHub、GitLab、Gitea 等读取分支、标签和 notes。也支持本机仓库的绝对路径。HTTPS 由 Git 凭证助手提供认证，SSH 使用 `ssh://git@主机/组织/项目.git` 形式，禁止直接在地址中写入口令。`repo import` 只导入 Git 历史。工单与评审通过[协作历史导入](history.md)迁入，附件和 LFS 对象单独传输。

```sh
og repo import https://github.com/example/lib.git acme/lib
og repo import-batch imports.json
og repo export lib.git -R acme/lib
og repo export lib.jsonl -R acme/lib --metadata
og repo mirror pull https://github.com/example/lib.git -R acme/lib --state pull.json --interval 900
og repo mirror push ssh://git@git.example.org/acme/lib.git -R acme/lib --state push.json
og task-status pull.json
```

[镜像与导出指南](mirrors.md)包含双向预演、批量导出与部分失败处理。

1.7 开发版支持单仓导入预检。第一次命令下载快照并统计分支、标签、notes、可达对象与历史 LFS 指针，不创建目标仓库。第二次命令使用相同的来源和目标复核快照后执行导入。需要指定默认分支时，两次都传入相同的 `--branch`。

```sh
og repo import https://gitlab.com/example/api.git acme/api --dry-run --state api-import.json --json
og repo import https://gitlab.com/example/api.git acme/api --state api-import.json
```

只加 `--dry-run` 时不保存快照。状态文件含私有分支名和对象 ID，保存在本人独占、可信的目录中。它与镜像任务文件格式不同。预检后来源变化时，尚未建仓的任务可重新预检。中断后原样重跑执行命令，客户端先按已记录的仓库 ID 复核目标。全部引用及默认分支匹配时直接返回成功。目标版本、路径或引用冲突时保留原仓库并停止。建仓响应丢失且尚未记录 ID 时需使用原 OpenGit 令牌核对，换令牌后不得自动接管同名仓库。

上述命令只迁入 Git 对象和引用。若存在 LFS 指针，请另行[迁移大文件](lfs.md)或使用已启用导入的 Web 界面。Web 访问私有来源时从本人凭证管理中选择与 GitHub 或 GitLab 实例匹配的只读 Token。

使用 1.3.0 版及后续版本的 `og` 导入或批量导入前，先升级服务端至 1.3.0 或更高版本。客户端若检测到服务端缺少空仓保护，会在拉取上游和建仓前退出。导入默认新建私有仓库，自动读取上游默认分支，也可显式指定 `--branch trunk`。示例清单使用独立仓库名。

```json
[
  {"source":"https://gitlab.com/example/api.git","name":"acme/api"},
  {"source":"/srv/legacy/tools.git","name":"acme/tools","branch":"trunk"}
]
```

批量导入返回各项结果，存在失败时退出码非零。若已建仓但首次推送失败，修复原因后用相同来源和仓库名重试。

```sh
og repo import --resume https://github.com/example/lib.git acme/lib
```

批量重试时只保留失败项，对已建仓的条目加上 `"resume": true`。客户端按当前账号补全短仓库名，重新拉取上游并核对默认分支。目标须为未归档、无待处理转移且没有分支、标签或 notes 的私有仓库。若目标已有引用，先核对首次推送是否已成功。需要继续同步时使用 `repo mirror pull`。

导出默认生成新的裸仓库目录。`--metadata` 另存协作元数据 JSON Lines，包括讨论和 Wiki 修订。完整个人令牌还可导出历史来源映射。附件仅含元数据。导出不包含已下线的片段功能和跨仓项目，完整实例恢复使用服务端备份。

镜像使用临时裸仓库，目标必须支持原子推送。默认仅运行一轮，失败重试两次。用 `--retries` 设置重试次数，`--interval` 指定每轮完成后的等待秒数并保持前台运行。默认拒绝非快进更新并保留目标独有引用。覆盖和删除分别需要 `--force --yes` 和 `--prune --yes`。目标仓库保护规则照常生效。

## 导入协作历史

```sh
og repo import-history github.json --format github --source github.com/example/lib -R acme/lib
og repo import-status --source github.com/example/lib -R acme/lib --json
```

需要仓库管理员的完整个人令牌。支持离线 GitHub 数据和通用 JSONL，断点续传时重跑同一命令即可。见[输入格式和编号映射](history.md)。

## Webhook 与邮件

在可访问目标系统的受信主机上启动独立的 `og` 进程。每个任务指定一个独立状态文件和一个仓库。使用仓库范围的只读令牌，仅向有权读取仓库事件的目标投递。

```sh
og webhook https://ci.example.org/events -R acme/demo --secret-file /secure/hook.key --state hook.json
og email --smtp smtp.example.org --from og@example.org --to team@example.org --username og --password-file /secure/smtp --state mail.json -R acme/demo
og task-status hook.json --json
```

指定一个或多个 `--event` 可筛选事件类型，`--replay` 按编号重投，详见 [Webhook 指南](webhooks.md)。Webhook 以 POST 发送原始事件 JSON。`X-OpenGit-Event` 为事件类型，`X-OpenGit-Delivery` 为 `epoch-id`，`X-Hub-Signature-256` 为 `sha256=` 加原始请求体的 HMAC-SHA256 小写十六进制签名。密钥文件至少 16 字节，去掉末尾换行。接收端应使用常量时间比较验证签名并按投递 ID 去重。仅接受 2xx，不跟随跳转，仅回环 IP 可用明文 HTTP。邮件使用隐式 TLS，默认端口 465。两种任务都可用 `--delivery-ca` 指定目标私有 CA。

首次从仓库可读历史开始投递，成功或过滤跳过后推进游标。`--once` 等待并投递一条事件后退出。默认失败后指数退避重试三次，超过 `--retries` 或订阅断开时退出，重启原命令可续读。实例恢复导致 epoch 变化时，先核对接收方记录再使用新的状态文件重放。通知和镜像均保留最近 100 条尝试记录。状态文件绑定登录主机、仓库 ID 与任务目标，只允许单个写入进程。请保存在安全的可写目录内。

## 直接调用 gRPC

```sh
og api Health --host git.example.com:50051
printf '%s' '{"repo":"acme/demo"}' | og api GetCapabilities --input -
printf '%s' '{"repo":"acme/demo"}' | og api GetRepository --input -
printf '%s' '{"repo":"acme/demo","title":"升级说明"}' | og api CreateIssue -i - --idempotency-key change-123
```

`og api` 按内置 [Protobuf 描述](../proto/opengit.proto) 解析 JSON，直接读取请求内的仓库字段。省略输入时使用空对象。`og api Health` 匿名读取版本和实例指纹。登录后通过 `GetCapabilities` 核对目标仓库的实际权限。按 Protobuf JSON 规则输出，64 位整数为十进制字符串，bytes 为 Base64。其他子命令的 `--json` 保留既有输出类型，处理整数时应使用支持完整精度的解析器。需要返回明文凭证的接口请使用专用 `og auth` 命令。流式接口请使用对应的克隆、归档、附件、导出或通知命令。
