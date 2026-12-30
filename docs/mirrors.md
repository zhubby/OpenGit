<!--
[INPUT]: 已登录的 og、客户端 Git、受信外部仓库和导出清单。
[OUTPUT]: 双向镜像预演、同步和批量导出操作步骤及错误处理。
[POS]: 受信客户端负责外部传输。实例恢复与一致性备份使用运维流程。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 镜像预演与批量导出

在安装了 Git、`og` 和 `git-remote-opengit` 的受信客户端登录。使用专用工作目录和独立 Git 配置，确认所用的凭证助手、SSH 配置和 Git 地址重写规则可信。外部仓库可使用无凭证的 HTTPS 地址、SSH 地址或本地绝对路径。导入和首次推送重试见[客户端指南](cli.md#批量导入导出和镜像)。

## 查看镜像计划

`pull` 从外部仓库读取并更新 OpenGit，`push` 从 OpenGit 读取并更新外部仓库。先预演，再核对来源、目标和待变更的引用。

```sh
og repo mirror pull https://github.com/example/lib.git -R acme/lib --dry-run --json
og repo mirror push ssh://git@git.example.org/acme/lib.git -R acme/lib --dry-run --prune
```

- 预演将源仓库拉到本机临时裸仓库，再通过 Git 原子推送的预演模式查询目标引用。两端都需要可用的凭证和网络。预演不更新目标引用，可能产生访问审计和网络流量。
- `--dry-run` 只执行一次，不重试，不能和 `--interval` 同用。可省略 `--state`，传入时也不会读取或写入任务状态和锁文件。
- JSON 的 `refs` 数组包含目标引用 `ref` 和 `action`。操作值包括 `create`、`fast-forward`、`force`、`delete`、`unchanged` 和 `rejected`。Git 拒绝预演时命令退出码非零。拉取失败时没有计划。
- 预演只反映本次获取的引用。实际写入仍受目标保护策略、配额和并发变更影响。删除和覆盖的预演可加 `--prune` 或 `--force`，真正执行这两类操作时还须加 `--yes`。

## 定期同步

```sh
og repo mirror pull https://github.com/example/lib.git -R acme/lib --state pull.json --interval 900
og repo mirror push ssh://git@git.example.org/acme/lib.git -R acme/lib --state push.json --retries 3
og task-status push.json --json
```

仅同步分支、标签和 notes，默认保留目标独有引用并拒绝非快进覆盖。目标必须支持原子推送。使用 `--interval` 时前台进程在每轮结束后等待指定秒数，省略时只运行一轮。每个目标和方向使用独立状态文件，状态保留最近 100 条尝试记录。该文件的目标指纹不包含可还原的 URL。外部 Git 的原始诊断可能带有凭证，客户端仅报告失败步骤。

## 导出一组仓库

准备 `repos.json`，数组中每项为仓库全名或仓库 ID。

```json
["acme/lib", "alice/lib", "acme/infra"]
```

```sh
og repo export-batch repos.json snapshot --metadata --json
```

父目录须可写，`snapshot` 必须不存在。命令创建仅当前用户可访问的目录。每个成功仓库使用独立的 `snapshot/<仓库ID>/repo.git` 裸仓库，保留默认分支、分支历史、标签和 notes。可用 `git --git-dir=snapshot/<仓库ID>/repo.git fsck` 检查结果。即使两个所有者使用同一仓库名，导出路径也相互独立。

`--metadata` 还在同一目录中生成 `metadata.jsonl`，需要仓库管理员权限和未限制操作范围的令牌。历史导入映射需要完整个人令牌。元数据包含协作记录，附件只含登记信息。已下线的片段功能不会出现在新导出中。LFS 对象和附件内容需另行传输。各仓库及其 Git 数据、协作元数据按顺序读取，导出期间仍可能发生变更。如需实例一致性备份，请使用[备份和恢复流程](database.md)。

`results.json` 和命令输出按清单顺序列出结果。成功项含输入名、当前全名、稳定 ID 和目录，失败项含输入名与错误。同一仓库重复出现时，后续项报错。遇到不可读仓库、下载失败或重复项会继续处理其余仓库，并以非零退出码结束。失败仓库的临时目录会被清理。重试时将失败项写入新清单，选择另一个尚不存在的输出目录。
