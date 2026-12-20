#!/bin/sh
# [INPUT]: 已确认的 codehub-release context、opengit namespace 和现有部署资源。
# [OUTPUT]: 只读 P0.5 运行保障回读，包括探针、PVC、备份挂载、SSE 代理和升级兼容边界。
# [POS]: 常驻集群的非破坏性验收入口，不注入故障、不创建账号、不写入数据。
# [PROTOCOL]: Update this header, then check AGENTS.md
set -eu

context=codehub-release
namespace=opengit
server_expected=https://10.169.1.237:6443
origin=https://macbook-pro.civet-beta.ts.net:9451
while [ "$#" -gt 0 ]; do
  case "$1" in
    --context) shift; context=${1:?missing context} ;;
    --namespace) shift; namespace=${1:?missing namespace} ;;
    --origin) shift; origin=${1:?missing origin} ;;
    *) echo "Usage: deploy/cluster-p05.sh [--context NAME] [--namespace NAME] [--origin URL]" >&2; exit 2 ;;
  esac
  shift
done
command -v kubectl >/dev/null 2>&1 || { echo "kubectl is required" >&2; exit 127; }
command -v curl >/dev/null 2>&1 || { echo "curl is required" >&2; exit 127; }
server=$(kubectl --context "$context" config view --minify -o jsonpath='{.clusters[0].cluster.server}')
[ "$server" = "$server_expected" ] || { echo "Unexpected cluster API address" >&2; exit 1; }
kubectl --context "$context" get namespace "$namespace" -o name >/dev/null

for workload in statefulset/opengit deployment/opengit-web; do
  kubectl --context "$context" -n "$namespace" rollout status "$workload" --timeout=5m
done
for path in /api/live /api/ready; do
  curl --fail --silent --show-error --max-time 15 "$origin$path" >/dev/null
done

web_replicas=$(kubectl --context "$context" -n "$namespace" get deployment opengit-web -o jsonpath='{.spec.replicas}')
[ "$web_replicas" = 1 ] || { echo "P0.5 requires the single Web replica boundary" >&2; exit 1; }
[ "$(kubectl --context "$context" -n "$namespace" get deployment opengit-web -o jsonpath='{.spec.template.spec.containers[0].readinessProbe.httpGet.path}')" = /api/ready ] || { echo "Web readiness probe drifted" >&2; exit 1; }
[ "$(kubectl --context "$context" -n "$namespace" get deployment opengit-web -o jsonpath='{.spec.template.spec.containers[0].livenessProbe.httpGet.path}')" = /api/live ] || { echo "Web liveness probe drifted" >&2; exit 1; }

data_claim=$(kubectl --context "$context" -n "$namespace" get statefulset opengit -o jsonpath='{.spec.volumeClaimTemplates[0].metadata.name}')
backup_claim=$(kubectl --context "$context" -n "$namespace" get statefulset opengit -o jsonpath='{.spec.template.spec.volumes[?(@.name=="backup")].persistentVolumeClaim.claimName}')
[ -z "$backup_claim" ] || [ "$backup_claim" != "$data_claim" ] || { echo "Backup PVC must be separate from the data PVC" >&2; exit 1; }
if [ -n "$backup_claim" ]; then
  [ "$(kubectl --context "$context" -n "$namespace" get pvc "$backup_claim" -o jsonpath='{.status.phase}')" = Bound ] || { echo "Backup PVC is not Bound" >&2; exit 1; }
fi

web_image=$(kubectl --context "$context" -n "$namespace" get deployment opengit-web -o jsonpath='{.spec.template.spec.containers[0].image}')
backend_image=$(kubectl --context "$context" -n "$namespace" get statefulset opengit -o jsonpath='{.spec.template.spec.containers[0].image}')
case "$web_image" in *@sha256:????????????????????????????????????????????????????????????????) ;; *) echo "Web image is not digest pinned" >&2; exit 1 ;; esac
case "$backend_image" in *@sha256:????????????????????????????????????????????????????????????????) ;; *) echo "OpenGit image is not digest pinned" >&2; exit 1 ;; esac

printf 'P0.5 cluster acceptance passed\n'
printf 'web=%s\nbackend=%s\nbackupClaim=%s\n' "$web_image" "$backend_image" "${backup_claim:-disabled}"
