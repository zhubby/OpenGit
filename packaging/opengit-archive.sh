#!/bin/sh
# [INPUT]: 本机 og、服务端快照目录、实例标识、已初始化的 restic 库和口令文件
# [OUTPUT]: 加密去重归档、实例内保留预演或执行、指定快照的独立恢复副本
# [POS]: 在受信备份主机运行，不修改在线数据、原始快照或其他实例的保留策略
# [PROTOCOL]: Update this header on change, then check AGENTS.md
set -eu
umask 077
export LC_ALL=C
unset CDPATH RESTIC_HOST

fail() { printf '%s\n' "$*" >&2; exit 1; }
usage() { fail '用法 opengit-archive.sh backup | list | retain N [--apply] | restore 快照ID 清单SHA256 新目录'; }
check_hash() {
    case "$1" in ''|*[!0-9a-f]*) fail '需要完整小写十六进制摘要' ;; esac
    [ "${#1}" -eq 64 ] || fail '摘要长度应为 64'
}
check_source() {
    for entry in repos blobs; do
        [ -d "$1/$entry" ] && [ ! -L "$1/$entry" ] || fail '快照目录不完整'
    done
    for entry in meta.db manifest.json; do
        [ -s "$1/$entry" ] && [ -f "$1/$entry" ] && [ ! -L "$1/$entry" ] || fail '快照文件不完整'
    done
    if command -v sha256sum >/dev/null; then
        checksum=$(sha256sum < "$1/manifest.json")
    else
        checksum=$(shasum -a 256 < "$1/manifest.json")
    fi
    [ "${checksum%% *}" = "$2" ] || fail '清单摘要不匹配'
}

instance=${OPENGIT_ARCHIVE_INSTANCE:?请为此实例配置固定的唯一标识}
case "$instance" in *[!a-z0-9_-]*) fail '实例标识只允许小写字母、数字、下划线和短横线' ;; esac
host="opengit-$instance"
tag=opengit-backup-v1
case "${RESTIC_REPOSITORY:-}" in
    /*) ;;
    s3:*@*) fail 'S3 地址不能内嵌凭据' ;;
    s3:https://*/*) ;;
    s3:http://127.0.0.1:*)
        port=${RESTIC_REPOSITORY#s3:http://127.0.0.1:}
        case "${port%%/*}" in ''|*[!0-9]*) fail '无效的回环端口' ;; esac ;;
    *) fail 'RESTIC_REPOSITORY 须为绝对路径或 HTTPS S3 地址' ;;
esac
case "${RESTIC_PASSWORD_FILE:-}" in /*) ;; *) fail 'RESTIC_PASSWORD_FILE 须为绝对路径' ;; esac
[ -z "${RESTIC_PASSWORD:-}${RESTIC_PASSWORD_COMMAND:-}${RESTIC_REPOSITORY_FILE:-}" ] || fail '请仅使用指定的归档库和口令文件'
[ -s "$RESTIC_PASSWORD_FILE" ] && [ -n "$(find "$RESTIC_PASSWORD_FILE" -prune -type f -user "$(id -un)" \( -perm 0400 -o -perm 0600 \) -print)" ] || fail '请使用本人所有的私有口令文件'
command -v jq >/dev/null || fail '需要 jq'
command -v restic >/dev/null || fail '需要 restic'
snapshots() { restic --json snapshots --host "$host" --tag "$tag"; }

case "${1:-}" in
backup)
    [ "$#" -eq 1 ] || usage
    root=${OPENGIT_BACKUP_DIR:?请指定本机可见的快照目录}
    case "$root" in /*) ;; *) fail '快照目录须为绝对路径' ;; esac
    [ -n "$(find "$root" -prune -type d -user "$(id -un)" -perm 0700 -print)" ] || fail '快照目录须归本人所有且权限为 0700'
    restic cat config >/dev/null
    name="archive-$(date -u +%Y%m%d-%H%M%S)-$$"
    report=$(og admin backup "$name" --json)
    sha=$(printf '%s\n' "$report" | jq -er --arg name "$name" 'select(.name == $name) | .manifest_sha256')
    check_hash "$sha"
    printf 'OpenGit %s  SHA-256 %s\n' "$name" "$sha" >&2
    [ ! -L "$root/$name" ] || fail '快照目录不能是链接'
    check_source "$root/$name" "$sha"
    # restic 可能在部分文件不可读时仍保存快照并返回非零。只将成功项纳入保留策略。
    summary=$(cd "$root/$name" && restic --json --quiet backup --host "$host" --group-by host \
        --tag opengit-pending --tag "sha256-$sha" manifest.json meta.db repos blobs)
    pending=$(printf '%s\n' "$summary" | jq -ser 'map(select(.message_type == "summary")) | select(length == 1) | .[0].snapshot_id')
    check_hash "$pending"
    # tag 的最后一行是统计信息，先汇总所有记录再要求唯一 ID，兼容 jq 1.6。
    promoted=$(restic --json tag --remove opengit-pending --add "$tag" "$pending")
    snapshot=$(printf '%s\n' "$promoted" | jq -ser --arg id "$pending" 'map(select(.old_snapshot_id == $id)) | select(length == 1) | .[0].new_snapshot_id')
    check_hash "$snapshot"
    jq -cn --arg name "$name" --arg sha "$sha" --arg id "$snapshot" \
        '{name:$name,manifest_sha256:$sha,snapshot_id:$id}'
    ;;
list)
    [ "$#" -eq 1 ] || usage
    snapshots
    ;;
retain)
    case "${2:-}" in ''|0*|*[!0-9]*) usage ;; esac
    case "$#:${3:-}" in
        2:) set -- "$2" --dry-run ;;
        3:--apply) set -- "$2" ;;
        *) usage ;;
    esac
    # 快照的原始路径按时间变化，保留策略只在同一主机的已完成归档内分组。
    restic forget --host "$host" --tag "$tag" --group-by host --keep-last "$@"
    ;;
restore)
    [ "$#" -eq 4 ] || usage
    check_hash "$2"
    check_hash "$3"
    case "$4" in /*) ;; *) fail '请指定新的绝对路径' ;; esac
    # restic 对指定 ID 不应用 --host 和 --tag 过滤。先核对归属与独立保管的摘要。
    index=$(snapshots)
    printf '%s\n' "$index" | jq -e --arg id "$2" --arg tag "sha256-$3" \
        'any(.[]; .id == $id and (.tags | index($tag)) != null)' >/dev/null || fail '归档 ID、实例或清单摘要不匹配'
    mkdir -m 0700 "$4"
    restic restore "$2" --target "$4" --verify --overwrite never
    check_source "$4" "$3"
    ;;
*) usage ;;
esac
