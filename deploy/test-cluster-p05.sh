#!/bin/sh
# [INPUT]: cluster-p05.sh 的命令替身和固定验收边界。
# [OUTPUT]: 脚本上下文、探针路径、备份 PVC 隔离及摘要固定的安全回归。
# [POS]: 不连接 Kubernetes 的 P0.5 脚本回归。
# [PROTOCOL]: Update this header, then check AGENTS.md
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/opengit-p05-test.XXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir "$work/bin"
export LOG="$work/log"
cat > "$work/bin/kubectl" <<'STUB'
#!/bin/sh
set -eu
printf 'kubectl %s\n' "$*" >> "$LOG"
case "$*" in
  *config\ view*) printf 'https://10.169.1.237:6443' ;;
  *get\ namespace*) printf 'namespace/opengit' ;;
  *rollout\ status*) printf 'ok' ;;
  *jsonpath=*spec.replicas*) printf '1' ;;
  *jsonpath=*readinessProbe*) printf '/api/ready' ;;
  *jsonpath=*livenessProbe*) printf '/api/live' ;;
  *jsonpath=*volumeClaimTemplates*) printf 'data-opengit-0' ;;
  *jsonpath=*persistentVolumeClaim.claimName*) printf '' ;;
  *jsonpath=*containers*image*) printf 'registry/opengit@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' ;;
  *jsonpath=*status.phase*) printf 'Bound' ;;
esac
STUB
cat > "$work/bin/curl" <<'STUB'
#!/bin/sh
printf 'curl %s\n' "$*" >> "$LOG"
exit 0
STUB
chmod +x "$work/bin/kubectl" "$work/bin/curl"
PATH="$work/bin:$PATH" "$root/deploy/cluster-p05.sh" > "$work/output"
grep -q 'P0.5 cluster acceptance passed' "$work/output"
grep -q -- '--context codehub-release' "$LOG"
printf 'P0.5 cluster script safety regression passed\n'
