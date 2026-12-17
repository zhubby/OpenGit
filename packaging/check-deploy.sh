#!/bin/sh
# [INPUT]: 同次构建的本地镜像、Compose 和 Helm
# [OUTPUT]: 双阶段激活、重建、持久卷和 Chart 渲染检查
# [POS]: 只操作随机项目名的临时卷，不访问 Kubernetes 集群
# [PROTOCOL]: Update this header on change, then check AGENTS.md

set -eu
export OPENGIT_IMAGE="${1:?provide local image}"
chart=deploy/helm/opengit
helm lint --strict "$chart"
helm template ci "$chart" --set bootstrap.existingSecret=ci-bootstrap >/dev/null
helm template ci "$chart" --set persistence.existingClaim=ci-data >/dev/null
tmp=$(mktemp -d)
project="og-$(openssl rand -hex 10)"
export OPENGIT_SECRETS_DIR="$tmp/secrets"
export OPENGIT_BIND=127.0.0.1 OPENGIT_GRPC_PORT=0 OPENGIT_HTTPS_PORT=0 OPENGIT_SSH_PORT=0 OPENGIT_TLS_HOST=localhost
compose() {
    docker compose -p "$project" -f deploy/compose.yaml "$@"
}
cleanup() {
    compose down --volumes
    rm -rf "$tmp"
}
trap cleanup EXIT
sh deploy/init-local.sh "$OPENGIT_SECRETS_DIR"
compose -f deploy/compose.init.yaml up --wait --wait-timeout 90
compose exec -T opengit og auth activate alice --host localhost:50051 < "$OPENGIT_SECRETS_DIR/bootstrap"
compose exec -T opengit og repo create demo --add-readme
compose exec -T opengit sha256sum /var/lib/opengit/data/ssh_host_ed25519_key > "$tmp/host"
compose up --wait --wait-timeout 90
compose exec -T opengit test ! -e /run/secrets/bootstrap
compose exec -T opengit sha256sum /var/lib/opengit/data/ssh_host_ed25519_key > "$tmp/after"
cmp "$tmp/host" "$tmp/after"
compose stop
compose run --no-deps --rm opengit verify
