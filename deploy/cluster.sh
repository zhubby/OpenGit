#!/bin/sh
# [INPUT]: 已确认的 codehub-release context、集群标识、固定部署 values 与已有 Secret/PVC。
# [OUTPUT]: 默认只读集群验收，显式 --deploy 或 --deploy-web 时更新既有 Helm 发布。
# [POS]: 默认部署入口，不创建本机测试实例或覆盖 kubeconfig 当前上下文。
# [PROTOCOL]: Update this header, then check AGENTS.md
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
context=codehub-release
namespace=opengit
mode=${1:---check}
case "$mode" in
  --check|--deploy|--deploy-web|--render) ;;
  *) echo 'Usage: deploy/cluster.sh [--check|--deploy|--deploy-web|--render]' >&2; exit 2 ;;
esac
[ "$#" -le 1 ] || { echo 'Expected at most one option' >&2; exit 2; }
cd "$root"
if [ "$mode" = --render ]; then
  helm template opengit deploy/helm/opengit -n "$namespace" -f deploy/cluster-opengit.yaml
  helm template opengit-web deploy/helm/opengit-web -n "$namespace" -f deploy/cluster-web.yaml
  exit 0
fi
server=$(kubectl --context "$context" config view --minify -o jsonpath='{.clusters[0].cluster.server}')
[ "$server" = https://10.169.1.237:6443 ] || { echo 'Unexpected cluster API address' >&2; exit 1; }
uid=$(kubectl --context "$context" get namespace kube-system -o jsonpath='{.metadata.uid}')
[ "$uid" = 291c7002-4e93-4e89-894c-6db9f57b1fe7 ] || { echo 'Unexpected cluster identity' >&2; exit 1; }
if [ "$mode" = --deploy ] || [ "$mode" = --deploy-web ]; then
  for name in data-opengit-0 data-opengit-db-0 opengit-web-data; do
    phase=$(kubectl --context "$context" -n "$namespace" get pvc "$name" -o jsonpath='{.status.phase}')
    [ "$phase" = Bound ] || { echo "PVC is not Bound: $name" >&2; exit 1; }
  done
  for name in opengit-postgres opengit-tls opengit-web-ca opengit-web-session; do
    kubectl --context "$context" -n "$namespace" get secret "$name" -o name >/dev/null
  done
  # 不回滚数据库格式，不修改数据库 Chart，不删除既有 PVC 或运行时 Secret。
  if [ "$mode" = --deploy ]; then
    helm upgrade opengit deploy/helm/opengit --kube-context "$context" -n "$namespace" \
      -f deploy/cluster-opengit.yaml --wait --timeout 10m
  fi
  helm upgrade opengit-web deploy/helm/opengit-web --kube-context "$context" -n "$namespace" \
    -f deploy/cluster-web.yaml --wait --timeout 10m
fi
kubectl --context "$context" -n "$namespace" rollout status statefulset/opengit --timeout=5m
kubectl --context "$context" -n "$namespace" get statefulsets,deployments,pods,services,pvc -o wide
./deploy/verify-opengit-web.sh --live --context "$context" --namespace "$namespace" --values deploy/cluster-web.yaml
curl --fail --silent --show-error --max-time 15 https://macbook-pro.civet-beta.ts.net:9451/api/ready
printf '\nCluster and Tailscale readiness passed\n'
