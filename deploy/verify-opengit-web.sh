#!/bin/sh
# [INPUT]: Web Chart、部署 values、显式 Kubernetes context/namespace 与已有 Secret 引用。
# [OUTPUT]: 模板检查或单副本、PVC、运行身份和 live/ready 探针的集群回读。
# [POS]: 默认只渲染。只有显式 --live/--install 才访问集群，不创建或输出 Secret。
# [PROTOCOL]: Update this header, then check AGENTS.md
set -eu
umask 077

chart=${OPENGIT_WEB_CHART:-deploy/helm/opengit-web}
release=${OPENGIT_WEB_RELEASE:-opengit-web}
namespace=${OPENGIT_WEB_NAMESPACE:-git}
context=${OPENGIT_WEB_CONTEXT:-}
values=${OPENGIT_WEB_VALUES:-}
output=${OPENGIT_WEB_MANIFEST:-}
mode=render
work=
forward_pid=

usage() {
  cat <<'HELP'
Usage: deploy/verify-opengit-web.sh [options]

Default mode only runs helm lint/template and performs no cluster operation.
  --render              Render and validate the chart (default)
  --live                Read back an installed release and probe it
  --install             Explicitly helm upgrade --install, then run live checks
  --chart PATH          Chart directory
  --values PATH         Operator values file (required for live/install)
  --release NAME        Helm release name (default opengit-web)
  --namespace NAME      Kubernetes namespace (default git)
  --context NAME        Kubernetes context (required for live/install)
  --output PATH         Keep rendered manifest at this path
  -h, --help            Show this help

The script never generates or outputs credential Secret data.
HELP
}

require_option_value() {
  [ "$#" -ge 2 ] && [ -n "$2" ] || { echo "Missing value for $1" >&2; exit 2; }
}
while [ "$#" -gt 0 ]; do
  case "$1" in
    --render) mode=render ;;
    --live) mode=live ;;
    --install) mode=install ;;
    --chart) require_option_value "$@"; shift; chart=$1 ;;
    --values) require_option_value "$@"; shift; values=$1 ;;
    --release) require_option_value "$@"; shift; release=$1 ;;
    --namespace) require_option_value "$@"; shift; namespace=$1 ;;
    --context) require_option_value "$@"; shift; context=$1 ;;
    --output) require_option_value "$@"; shift; output=$1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

command -v helm >/dev/null 2>&1 || { echo "helm is required" >&2; exit 127; }
[ -d "$chart" ] || { echo "Chart not found: $chart" >&2; exit 2; }
if [ -n "$values" ]; then
  [ -f "$values" ] || { echo "Values file not found: $values" >&2; exit 2; }
fi
if [ "$mode" != render ]; then
  [ -n "$context" ] && [ -n "$values" ] || { echo "--$mode requires explicit --context and --values" >&2; exit 2; }
  command -v kubectl >/dev/null 2>&1 || { echo "kubectl is required for --$mode" >&2; exit 127; }
  command -v curl >/dev/null 2>&1 || { echo "curl is required for --$mode" >&2; exit 127; }
fi
work=$(mktemp -d "${TMPDIR:-/tmp}/opengit-web-verify.XXXXXX")
cleanup_web_verification() {
  if [ -n "$forward_pid" ]; then
    kill "$forward_pid" 2>/dev/null || true
    wait "$forward_pid" 2>/dev/null || true
  fi
  [ -z "$work" ] || rm -rf "$work"
}
trap cleanup_web_verification EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

set -- helm lint "$chart"
[ -n "$values" ] && set -- "$@" -f "$values"
[ -n "$values" ] || set -- "$@" --set web.origin=https://git.example.test
"$@"
manifest=$work/manifest.yaml
set -- helm template "$release" "$chart" --namespace "$namespace"
[ -n "$values" ] && set -- "$@" -f "$values"
[ -n "$values" ] || set -- "$@" --set web.origin=https://git.example.test
"$@" > "$manifest"
grep -q '^kind: Deployment$' "$manifest" || { echo "Rendered manifest has no Deployment" >&2; exit 1; }
grep -q '^kind: Service$' "$manifest" || { echo "Rendered manifest has no Service" >&2; exit 1; }
grep -q 'persistentVolumeClaim:' "$manifest" || { echo "Rendered manifest has no persistent volume reference" >&2; exit 1; }
grep -q 'path: /api/live' "$manifest" || { echo "Liveness probe is missing" >&2; exit 1; }
grep -q 'path: /api/ready' "$manifest" || { echo "Readiness probe is missing" >&2; exit 1; }
if grep -q '^kind: Ingress$' "$manifest"; then
  grep -q 'nginx.ingress.kubernetes.io/proxy-buffering: "off"' "$manifest" || { echo "Ingress must disable proxy buffering" >&2; exit 1; }
fi
if [ -n "$output" ]; then cp "$manifest" "$output"; fi
printf 'Web Helm rendering passed\n'
[ "$mode" != render ] || exit 0

web_kubectl() { kubectl --context "$context" --namespace "$namespace" "$@"; }
if [ "$mode" = install ]; then
  helm upgrade --install "$release" "$chart" --namespace "$namespace" --kube-context "$context" --create-namespace --wait --timeout 10m -f "$values"
fi
web_kubectl get deployment "$release" -o wide
web_kubectl rollout status "deployment/$release" --timeout=10m
web_kubectl get service "$release" -o wide
[ "$(web_kubectl get deployment "$release" -o jsonpath='{.spec.replicas}')" = 1 ] || { echo "Only one Web replica is supported" >&2; exit 1; }
[ "$(web_kubectl get deployment "$release" -o jsonpath='{.spec.template.spec.securityContext.runAsUser}')" = 1001 ] || { echo "Unexpected Web runAsUser" >&2; exit 1; }
[ "$(web_kubectl get deployment "$release" -o jsonpath='{.spec.template.spec.containers[0].securityContext.readOnlyRootFilesystem}')" = true ] || { echo "Web root filesystem must be read-only" >&2; exit 1; }
[ "$(web_kubectl get deployment "$release" -o jsonpath='{.spec.template.spec.containers[0].livenessProbe.httpGet.path}')" = /api/live ] || { echo "Unexpected liveness probe" >&2; exit 1; }
[ "$(web_kubectl get deployment "$release" -o jsonpath='{.spec.template.spec.containers[0].readinessProbe.httpGet.path}')" = /api/ready ] || { echo "Unexpected readiness probe" >&2; exit 1; }
[ "$(web_kubectl get deployment "$release" -o jsonpath='{.spec.template.spec.containers[0].startupProbe.httpGet.path}')" = /api/live ] || { echo "Unexpected startup probe" >&2; exit 1; }
claims=$(web_kubectl get deployment "$release" -o jsonpath='{range .spec.template.spec.volumes[*]}{.persistentVolumeClaim.claimName}{"\n"}{end}' | sed '/^$/d')
[ -n "$claims" ] || { echo "No Web PVC is mounted" >&2; exit 1; }
for claim in $claims; do
  [ "$(web_kubectl get pvc "$claim" -o jsonpath='{.status.phase}')" = Bound ] || { echo "Web PVC is not Bound: $claim" >&2; exit 1; }
done
if grep -q '^kind: Ingress$' "$manifest"; then web_kubectl get ingress "$release" -o wide; fi
pod=$(web_kubectl get pods -l "app.kubernetes.io/name=opengit-web,app.kubernetes.io/instance=$release" -o jsonpath='{.items[0].metadata.name}')
[ -n "$pod" ] || { echo "No Web pod found" >&2; exit 1; }
# The port-forward is local and only its own process and private log are cleaned up.
kubectl --context "$context" --namespace "$namespace" port-forward "pod/$pod" 0:3000 >"$work/port-forward.log" 2>&1 &
forward_pid=$!
port=
attempt=0
while [ "$attempt" -lt 50 ]; do
  port=$(sed -n 's/.*127.0.0.1:\([0-9][0-9]*\).*/\1/p' "$work/port-forward.log" | head -n 1)
  [ -z "$port" ] || break
  kill -0 "$forward_pid" 2>/dev/null || { cat "$work/port-forward.log" >&2; exit 1; }
  sleep 0.1
  attempt=$((attempt + 1))
done
[ -n "$port" ] || { echo "Port-forward did not become ready" >&2; exit 1; }
curl --fail --silent --show-error --max-time 10 "http://127.0.0.1:$port/api/live" >/dev/null
curl --fail --silent --show-error --max-time 10 "http://127.0.0.1:$port/api/ready" >/dev/null
printf 'Web deployment, mounted PVC and live/ready probes passed for pod %s\n' "$pod"
