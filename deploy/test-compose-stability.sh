#!/bin/sh
# [INPUT]: 已构建的 Core/Web 镜像、Docker Compose 和 og 客户端
# [OUTPUT]: 一次性隔离项目的 Compose、升级、备份、恢复和损坏快照验收回读
# [POS]: 仅操作随机项目名、临时目录和临时端口，不连接常驻环境
# [PROTOCOL]: Update this header, then check AGENTS.md

set -eu

root=$(cd "$(dirname -- "$0")/.." && pwd)
project="opengit-stability-$$_$(date +%s)"
work=$(mktemp -d "${TMPDIR:-/tmp}/opengit-stability-compose.XXXXXX")
secrets="$work/secrets"
data="$work/core"
web_data="$work/web"
backup_dir="$work/backups"
og_config="$work/og"
snapshot="pre-upgrade"
image=${OPENGIT_IMAGE:-opengit:1.14.11-local}
web_image=${OPENGIT_WEB_IMAGE:-opengit-web:1.14.11-local}
og_bin=${OG_BIN:-}

cleanup() {
  if [ "${KEEP_COMPOSE_ARTIFACTS:-}" = "1" ]; then
    echo "keeping Compose artifacts at $work (project $project)" >&2
    return
  fi
  docker compose -p "$project" -f "$root/deploy/compose.yaml" down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT INT TERM

command -v docker >/dev/null 2>&1 || { echo "docker is required" >&2; exit 2; }
command -v curl >/dev/null 2>&1 || { echo "curl is required" >&2; exit 2; }
command -v openssl >/dev/null 2>&1 || { echo "openssl is required" >&2; exit 2; }
command -v python3 >/dev/null 2>&1 || { echo "python3 is required" >&2; exit 2; }
command -v sqlite3 >/dev/null 2>&1 || { echo "sqlite3 is required" >&2; exit 2; }
[ -n "$og_bin" ] || {
  if [ -x "$root/target/release/og" ]; then og_bin="$root/target/release/og"
  elif [ -x "$root/target/debug/og" ]; then og_bin="$root/target/debug/og"
  else
    if command -v og >/dev/null 2>&1; then og_bin=$(command -v og)
    else echo "set OG_BIN or build og first" >&2; exit 2
    fi
  fi
}
docker image inspect "$image" "$web_image" >/dev/null

free_port() {
  python3 - <<'PY'
import socket
with socket.socket() as sock:
    sock.bind(("127.0.0.1", 0))
    print(sock.getsockname()[1])
PY
}

grpc_port=$(free_port)
https_port=$(free_port)
ssh_port=$(free_port)
web_port=$(free_port)
mkdir -p "$data" "$web_data" "$backup_dir" "$og_config"

export OPENGIT_IMAGE="$image"
export OPENGIT_WEB_IMAGE="$web_image"
export OPENGIT_SECRETS_DIR="$secrets"
export OPENGIT_VOLUME="$data"
export OPENGIT_WEB_VOLUME="$web_data"
export OPENGIT_BIND=127.0.0.1
export OPENGIT_GRPC_PORT="$grpc_port"
export OPENGIT_HTTPS_PORT="$https_port"
export OPENGIT_SSH_PORT="$ssh_port"
export OPENGIT_WEB_PORT="$web_port"
export OPENGIT_TLS_HOST=localhost
export WEB_ORIGIN="http://127.0.0.1:$web_port"
export WEB_COOKIE_SECURE=false
export OPENGIT_BACKUP_DIR="$backup_dir"
export OPENGIT_CONFIG_DIR="$og_config"

sh "$root/deploy/init-local.sh" "$secrets"

compose() {
  docker compose -p "$project" -f "$root/deploy/compose.yaml" "$@"
}
compose_backup() {
  docker compose -p "$project" -f "$root/deploy/compose.yaml" -f "$root/deploy/compose.backup.yaml" "$@"
}
og() {
  "$og_bin" --host "127.0.0.1:$grpc_port" --ca "$secrets/ca.crt" "$@"
}
echo "[1/8] render Compose overlays"
compose config --quiet
compose_backup config --quiet

echo "[2/8] start Core and Web, then check live/ready"
compose -f "$root/deploy/compose.init.yaml" up -d --wait
curl --fail --silent --show-error "$WEB_ORIGIN/api/live" >/dev/null
curl --fail --silent --show-error "$WEB_ORIGIN/api/ready" >/dev/null

echo "[3/8] activate and exercise the Web session path"
og auth activate alice --email alice@example.test < "$secrets/bootstrap" >/dev/null
csrf=$(curl --fail --silent --show-error -c "$work/cookies" -H "Origin: $WEB_ORIGIN" "$WEB_ORIGIN/api/auth/csrf")
csrf_token=$(printf '%s' "$csrf" | python3 -c 'import json,sys; print(json.load(sys.stdin)["data"]["token"])')
login=$(curl --fail --silent --show-error -b "$work/cookies" -c "$work/cookies" \
  -H "Origin: $WEB_ORIGIN" -H "content-type: application/json" -H "x-csrf-token: $csrf_token" \
  --data '{"login":"opengit","password":"opengit"}' "$WEB_ORIGIN/api/auth/login")
printf '%s' "$login" | python3 -c 'import json,sys; assert json.load(sys.stdin)["data"]["login"] == "opengit"'

echo "[4/8] remove bootstrap overlay and verify persistence after restart"
compose -f "$root/deploy/compose.init.yaml" stop >/dev/null
compose up -d --wait
og repo create demo --add-readme >/dev/null
compose restart >/dev/null
compose up -d --wait
og repo view alice/demo --json >/dev/null

echo "[5/8] stop writes, verify, backup and run migrate twice"
compose_backup stop >/dev/null
compose_backup run --rm --no-deps opengit verify >/dev/null
compose_backup run --rm --no-deps opengit backup "/backups/$snapshot" >/dev/null
compose_backup run --rm --no-deps opengit migrate >/dev/null
compose_backup run --rm --no-deps opengit migrate >/dev/null
compose_backup run --rm --no-deps opengit verify >/dev/null

echo "[6/8] start again and verify Core/Web after maintenance"
compose up -d --wait
curl --fail --silent --show-error "$WEB_ORIGIN/api/ready" >/dev/null
og auth status >/dev/null
og repo view alice/demo --json >/dev/null

echo "[7/8] restore to a new directory, verify, and read back account/repository"
restored="$work/restored"
mkdir -m 0777 "$restored"
docker run --rm \
  -e OPENGIT_DATA=/var/lib/opengit/data -e OPENGIT_RECOVERY_TOKEN="$(openssl rand -hex 32)" \
  -v "$restored:/var/lib/opengit" -v "$backup_dir/$snapshot:/restore:ro" \
  "$image" restore /restore >/dev/null
docker run --rm -e OPENGIT_DATA=/var/lib/opengit/data -v "$restored:/var/lib/opengit" "$image" verify >/dev/null
[ -f "$restored/data/local-only" ]
sqlite3 "$restored/data/meta.db" "SELECT name FROM principals WHERE name='alice';" | grep -qx alice
sqlite3 "$restored/data/meta.db" "SELECT name FROM repos WHERE name='demo';" | grep -qx demo

echo "[8/8] reject a damaged manifest"
damaged="$work/damaged"
damaged_target="$work/damaged-target"
cp -R "$backup_dir/$snapshot" "$damaged"
python3 - "$damaged/manifest.json" <<'PY'
import json
import sys
path = sys.argv[1]
with open(path, encoding="utf-8") as handle:
    manifest = json.load(handle)
first = next(iter(manifest))
manifest[first] = "0" * 64
with open(path, "w", encoding="utf-8") as handle:
    json.dump(manifest, handle, sort_keys=True)
PY
mkdir -m 0777 "$damaged_target"
if docker run --rm -e OPENGIT_DATA=/var/lib/opengit/data -e OPENGIT_RECOVERY_TOKEN="$(openssl rand -hex 32)" \
  -v "$damaged_target:/var/lib/opengit" -v "$damaged:/restore:ro" "$image" restore /restore >/dev/null 2>&1; then
  echo "damaged manifest was accepted" >&2
  exit 1
fi

echo "Compose stability acceptance passed: project=$project backup=$backup_dir/$snapshot"
