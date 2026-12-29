#!/bin/sh
# [INPUT]: 本机 Helm 与 Web Chart，测试用 kubectl/curl 替身。
# [OUTPUT]: 固定 NodePort、Git 克隆入口、自建 GitLab HTTP 实例清单、默认不访问集群、显式上下文、现有 PVC 与转发清理的回归结果。
# [POS]: 集群验收脚本的安全回归，不连接 Kubernetes，也不替代真实集群验收。
# [PROTOCOL]: Update this header, then check AGENTS.md
set -eu
umask 077
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
real_helm=$(command -v helm)
work=$(mktemp -d "${TMPDIR:-/tmp}/opengit-web-verify-test.XXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
mkdir "$work/bin"
export REAL_HELM="$real_helm" VERIFY_TEST_LOG="$work/commands.log" VERIFY_TEST_PID="$work/forward.pid"
cat > "$work/bin/helm" <<'STUB'
#!/bin/sh
set -eu
if [ "$1" = upgrade ]; then
  printf 'helm' >> "$VERIFY_TEST_LOG"
  printf ' <%s>' "$@" >> "$VERIFY_TEST_LOG"
  printf '\n' >> "$VERIFY_TEST_LOG"
  exit 0
fi
exec "$REAL_HELM" "$@"
STUB
cat > "$work/bin/kubectl" <<'STUB'
#!/bin/sh
set -eu
printf 'kubectl' >> "$VERIFY_TEST_LOG"
printf ' <%s>' "$@" >> "$VERIFY_TEST_LOG"
printf '\n' >> "$VERIFY_TEST_LOG"
case "$*" in
  *port-forward*)
    echo $$ > "$VERIFY_TEST_PID"
    printf 'Forwarding from 127.0.0.1:43210 -> 3000\n'
    trap 'exit 0' TERM INT
    while :; do sleep 0.1; done ;;
  *jsonpath=*spec.replicas*) printf 1 ;;
  *jsonpath=*runAsUser*) printf 1001 ;;
  *jsonpath=*readOnlyRootFilesystem*) printf true ;;
  *jsonpath=*livenessProbe*) printf /api/live ;;
  *jsonpath=*readinessProbe*) printf /api/ready ;;
  *jsonpath=*startupProbe*) printf /api/live ;;
  *jsonpath=*persistentVolumeClaim.claimName*) printf 'session-existing\n' ;;
  *jsonpath=*status.phase*) printf Bound ;;
  *jsonpath=*metadata.name*) printf web-pod ;;
esac
STUB
cat > "$work/bin/curl" <<'STUB'
#!/bin/sh
printf 'curl' >> "$VERIFY_TEST_LOG"
printf ' <%s>' "$@" >> "$VERIFY_TEST_LOG"
printf '\n' >> "$VERIFY_TEST_LOG"
exit "${VERIFY_TEST_CURL_EXIT:-0}"
STUB
chmod +x "$work/bin/helm" "$work/bin/kubectl" "$work/bin/curl"
export PATH="$work/bin:$PATH"
cat > "$work/values.yaml" <<'VALUES'
web:
  origin: https://git.example.test
persistence:
  existingClaim: session-existing
ingress:
  annotations:
    nginx.ingress.kubernetes.io/proxy-buffering: "on"
    nginx.ingress.kubernetes.io/proxy-read-timeout: "1"
    nginx.ingress.kubernetes.io/proxy-send-timeout: "1"
VALUES
cd "$root"
./deploy/verify-opengit-web.sh --render --output "$work/kept.yaml" >/dev/null
[ -s "$work/kept.yaml" ]
[ ! -e "$VERIFY_TEST_LOG" ] || { echo 'render unexpectedly accessed cluster tools' >&2; exit 1; }
"$REAL_HELM" template ports deploy/helm/opengit-web --set web.origin=https://git.example.test \
  --set service.type=NodePort --set service.nodePort=30821 > "$work/web-nodeport.yaml"
grep -q 'nodePort: 30821' "$work/web-nodeport.yaml"
if grep -Eq 'name: OPENGIT_GIT_(HTTP|SSH)_ORIGIN' "$work/web-nodeport.yaml"; then echo 'unset Git origins were rendered' >&2; exit 1; fi
"$REAL_HELM" template clone deploy/helm/opengit-web -f deploy/cluster-web.yaml > "$work/web-clone.yaml"
grep -A1 'name: OPENGIT_GIT_HTTP_ORIGIN' "$work/web-clone.yaml" | grep -Fq '"https://macbook-pro.civet-beta.ts.net:30443"'
grep -A1 'name: OPENGIT_GIT_SSH_ORIGIN' "$work/web-clone.yaml" | grep -Fq '"ssh://macbook-pro.civet-beta.ts.net:30222"'
render_imports() {
  "$REAL_HELM" template imports deploy/helm/opengit-web -f "$work/values.yaml" \
    --set imports.enabled=true --set imports.lfsOrigin=https://git.example.test "$@"
}
render_imports > "$work/imports-default.yaml"
if grep -q 'name: WEB_IMPORT_GITLAB_HTTP_INSTANCES' "$work/imports-default.yaml"; then echo 'HTTP imports enabled by default' >&2; exit 1; fi
render_imports --set 'imports.gitlabHttpInstances[0]=http://gitlab.example.test:8080/team' \
  --set 'imports.gitlabHttpInstances[1]=http://gitlab2.example.test' > "$work/imports.yaml"
awk '
  /^        - name:/ { container = $3 }
  /name: WEB_IMPORT_GITLAB_HTTP_INSTANCES/ {
    getline
    if ($2 != "\"http://gitlab.example.test:8080/team,http://gitlab2.example.test\"") exit 1
    seen[container]++
  }
  END { if (seen["web"] != 1 || seen["importer"] != 1) exit 1 }
' "$work/imports.yaml"
if render_imports --set 'imports.gitlabHttpInstances[0]=http://user@gitlab.example.test' >/dev/null 2>&1; then echo 'GitLab instance with embedded credentials accepted' >&2; exit 1; fi
if render_imports --set imports.lfsOrigin=http://git.example.test >/dev/null 2>&1; then echo 'HTTP OpenGit LFS origin accepted' >&2; exit 1; fi
"$REAL_HELM" template ports deploy/helm/opengit-web --set web.origin=https://git.example.test \
  --set service.nodePort=30821 > "$work/web-clusterip.yaml"
if grep -q 'nodePort:' "$work/web-clusterip.yaml"; then echo 'ClusterIP rendered a nodePort' >&2; exit 1; fi
"$REAL_HELM" template ports deploy/helm/opengit --set service.type=NodePort \
  --set service.nodePorts.grpc=30051 --set service.nodePorts.https=30443 \
  --set service.nodePorts.ssh=30222 > "$work/backend-nodeport.yaml"
for port in 30051 30443 30222; do grep -q "nodePort: $port" "$work/backend-nodeport.yaml"; done
if ./deploy/verify-opengit-web.sh --live >/dev/null 2>&1; then echo 'live accepted implicit context/values' >&2; exit 1; fi
if ./deploy/verify-opengit-web.sh --values >/dev/null 2>&1; then echo 'missing value accepted' >&2; exit 1; fi
if "$REAL_HELM" template invalid deploy/helm/opengit-web --set web.origin=https://git.example.test --set replicaCount=2 >/dev/null 2>&1; then echo 'multi-replica SQLite deployment accepted' >&2; exit 1; fi
"$REAL_HELM" template ingress deploy/helm/opengit-web -f "$work/values.yaml" --set ingress.enabled=true --set opengit.compatibleVersion=1.7.2 > "$work/ingress.yaml"
grep -q '^kind: Ingress$' "$work/ingress.yaml"
grep -q 'nginx.ingress.kubernetes.io/proxy-buffering: "off"' "$work/ingress.yaml"
grep -q 'nginx.ingress.kubernetes.io/proxy-read-timeout: "60"' "$work/ingress.yaml"
grep -q 'nginx.ingress.kubernetes.io/proxy-send-timeout: "60"' "$work/ingress.yaml"
grep -A1 'name: OPENGIT_COMPATIBLE_VERSION' "$work/ingress.yaml" | grep -q '"1.7.2"'
./deploy/verify-opengit-web.sh --live --context test-isolated --namespace isolated --values "$work/values.yaml" --output "$work/kept-live.yaml" >/dev/null
[ -s "$work/kept-live.yaml" ]
grep -q '<--context> <test-isolated> <--namespace> <isolated>' "$VERIFY_TEST_LOG"
grep -q '<get> <pvc> <session-existing>' "$VERIFY_TEST_LOG"
[ -f "$VERIFY_TEST_PID" ]
if kill -0 "$(cat "$VERIFY_TEST_PID")" 2>/dev/null; then echo 'port-forward survived script cleanup' >&2; exit 1; fi
./deploy/verify-opengit-web.sh --install --context test-isolated --namespace isolated --values "$work/values.yaml" >/dev/null
grep -q 'helm <upgrade> <--install> <opengit-web> .*<--kube-context> <test-isolated>' "$VERIFY_TEST_LOG"
if kill -0 "$(cat "$VERIFY_TEST_PID")" 2>/dev/null; then echo 'install port-forward survived cleanup' >&2; exit 1; fi
if VERIFY_TEST_CURL_EXIT=22 ./deploy/verify-opengit-web.sh --live --context test-isolated --namespace isolated --values "$work/values.yaml" >/dev/null 2>&1; then
  echo 'failed HTTP probe was accepted' >&2; exit 1
fi
if kill -0 "$(cat "$VERIFY_TEST_PID")" 2>/dev/null; then echo 'failed probe port-forward survived cleanup' >&2; exit 1; fi
printf 'Web verification script safety regression passed\n'
