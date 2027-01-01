<!--
[INPUT]: og 管理员会话、专用快照目录、restic 加密库、实例标识和恢复目标。
[OUTPUT]: 定时归档、归档与资源凭据边界、保留预演、失败排查和隔离恢复演练。
[POS]: 可选的主机侧运维脚本，沿用 OpenGit 在线快照及停服恢复格式。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 定时加密归档与恢复

`opengit-archive.sh` 先通过 `og admin backup` 生成一次[在线全量快照](operations.md#在线备份)，再用 restic 将新增数据块加密写入独立存储。每份归档都能直接恢复。服务端仍需为每次全量快照预留空间，原始明文快照不会自动删除。restic 的归档凭据只需提供给归档进程。若[资源文件存储](upkeep.md#资源文件存储)中仍有 S3 对象，Core 在制作快照时还需使用其独立的存储凭据。

## 准备归档主机

在能访问备份卷的主机上运行。源码脚本位于 `packaging/opengit-archive.sh`，离线包中位于 `bin/`。将脚本、`og`、restic、jq 和 sha256sum 或 shasum 放入受信任的 PATH。使用 restic 0.20.0 与 jq 1.6 测试。按[登录说明](cli.md)为备份账号准备完整实例管理员会话，核对服务地址和 TLS。使用独立受限账号运行，避免向其他进程共享凭据。

1. 将服务端 `OPENGIT_BACKUP_DIR` 配置为数据卷外的专用加密目录，在脚本中填写同一目录的本机绝对路径。目录须归运行账号所有且权限为 0700。容器部署可使用相同 UID 的宿主机挂载目录。
2. 为实例分配长期唯一标识，只使用小写字母、数字、下划线和短横线。每个实例建议使用独立归档库。相同标识和相同库会共用保留策略。
3. 通过密钥管理系统提供随机的非空 restic 口令文件。使用本人所有的常规文件，权限 0400 或 0600。单独保管离线口令副本、SSH 主机密钥和备份回执。口令丢失后无法解密。

以下环境配置可保存在仅运行账号可读写的 `/etc/opengit/archive.env`。它由 shell 加载，须防止他人修改。

```sh
export PATH=/opt/opengit/bin:/usr/local/bin:/usr/bin:/bin
export OPENGIT_CONFIG_DIR=/var/lib/og-backup/client
export OPENGIT_BACKUP_DIR=/srv/opengit-snapshots
export OPENGIT_ARCHIVE_INSTANCE=forge-east
export RESTIC_PASSWORD_FILE=/run/secrets/og-restic-password
export RESTIC_REPOSITORY=/mnt/independent/opengit-restic
```

使用 S3 兼容存储时，将 `RESTIC_REPOSITORY` 换成 `s3:https://s3.example.org/backup-bucket/forge-east`。预先建立专用桶，通过受限的运行环境提供 `AWS_ACCESS_KEY_ID` 和 `AWS_SECRET_ACCESS_KEY`，按需指定 `AWS_DEFAULT_REGION`。不要把凭据写入地址、命令参数或版本库。只授予该前缀的读写与列举权限，以及 restic 清理锁和替换快照标签所需的删除权限。仅本机回环测试允许 `s3:http://127.0.0.1:端口/桶名`。使用外部服务前核算存储及流量费用。

## 首次归档和定时执行

仅在确认目标为全新归档库时单独执行一次 `restic init`。使用既有库时直接检查和归档。

```sh
umask 077
. /etc/opengit/archive.env
restic cat config >/dev/null
opengit-archive.sh backup
opengit-archive.sh list
```

成功时，标准输出的 JSON 回执包含源快照名 `name`、清单摘要 `manifest_sha256` 和归档快照完整 ID `snapshot_id`。将回执保存到独立的受保护位置。脚本先核对服务返回的清单摘要，上传时使用 `opengit-pending` 标签，成功后才改为 `opengit-backup-v1`。如果命令失败，先核对服务审计和源目录，再检查 `restic snapshots --host "opengit-$OPENGIT_ARCHIVE_INSTANCE" --tag opengit-pending`。部分上传也可能产生快照，保留策略和脚本恢复都会跳过这些记录。失败后重新执行会生成新的全量快照。

Linux 可在备份账号的 crontab 中按主机时区每天 02:15 执行一次。预先创建私有目录 `/var/lib/og-backup`，配置日志轮转、回执异地保存和失败告警。`flock -n` 防止定时任务重叠。

```cron
15 2 * * * umask 077 && . /etc/opengit/archive.env && flock -n /var/lib/og-backup/archive.lock opengit-archive.sh backup >>/var/lib/og-backup/receipts.jsonl 2>>/var/lib/og-backup/archive.log
```

## 保留最近 N 份

先恢复演练，再执行保留操作。以下命令只选取当前实例的已完成归档，默认预演。请复核当前库、实例标识和即将移除的 ID。执行时会按当时的快照列表重新计算。

```sh
opengit-archive.sh retain 14
# 确认后才执行以下命令
opengit-archive.sh retain 14 --apply
```

`--apply` 会移除超出保留数量的归档快照记录。脚本不会执行整库 `prune`、清理未完成归档或删除任何本机明文快照。请监测两处剩余空间，并单独安排经过核验的清理。不要在备份、恢复或保留操作期间并行清理数据块。

## 隔离恢复演练

在受信主机上加载相同归档库和实例配置，准备受限的恢复目录。用独立回执中的完整小写十六进制值设置 `SNAPSHOT_ID` 和 `MANIFEST_SHA256`。目标目录都必须尚不存在。定期执行 `restic check --read-data` 会读取整个库，请预留时间和流量。

```sh
umask 077
. /etc/opengit/archive.env
opengit-archive.sh restore "$SNAPSHOT_ID" "$MANIFEST_SHA256" /srv/dr/snapshot
```

脚本核对归档所属实例、完成标签和摘要，解密到新目录并校验恢复文件与清单摘要。失败时可能留下不完整的明文目录，保留现场，在另一个新目录重试。随后按[停服恢复](operations.md#停服备份与恢复)通过受限环境注入新的 `OPENGIT_RECOVERY_TOKEN`。以下示例使用隔离 SQLite 实例，避免连接现有数据库。

```sh
unset OPENGIT_DATABASE_URL OPENGIT_DATABASE_URL_FILE
export OPENGIT_DATABASE=sqlite
export OPENGIT_DATA=/srv/dr/instance
opengit restore /srv/dr/snapshot
opengit verify
```

仅在回环地址启动恢复实例，复查工单、分支、附件和权限。恢复会使旧凭据失效。快照目录、还原副本和客户端配置都需要按敏感明文保护。
