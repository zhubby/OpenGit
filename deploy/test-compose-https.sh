#!/usr/bin/env bash
# [INPUT]: 本地同版三个镜像、mdBook 输出、og、Docker Compose、nginx、jq、Git 和 OpenSSL。
# [OUTPUT]: 回环 HTTPS、会话、管理员手册、Git 双传输、附件、SSE、导入套接字及版本拒绝实测。
# [POS]: 独立临时项目，使用私有 CA 和随机端口。只操作本次创建的卷和进程。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
set -euo pipefail
umask 077
root=$(cd "$(dirname "$0")/.." && pwd)
templates=${DEPLOY_DIR:-$root/deploy}
og_bin=${OG_BIN:-$root/target/release/og}
work=$(mktemp -d /tmp/opengit-https.XXXXXXXX)
project="og-https-$(openssl rand -hex 8)"
export OPENGIT_VOLUME=data OPENGIT_WEB_VOLUME=web-data OPENGIT_BIND=127.0.0.1
export OPENGIT_CONFIG_DIR="$work/config" OPENGIT_SECRETS_DIR="$work/secrets"
export OPENGIT_TLS_HOST=core.test WEB_IMPORT_ROOT="$work/import" WEB_COOKIE_SECURE=true
export OPENGIT_COMPATIBLE_VERSION=$("$og_bin" --version | awk '{print $2}')
export WEB_CREDENTIAL_KEY=$(openssl rand -base64 32)
read -r OPENGIT_GRPC_PORT OPENGIT_HTTPS_PORT OPENGIT_SSH_PORT OPENGIT_WEB_PORT port < <(
  python3 - <<'PY'
import socket
sockets = [socket.socket() for _ in range(5)]
for s in sockets:
    s.bind(("127.0.0.1", 0))
print(*(s.getsockname()[1] for s in sockets))
PY
)
export OPENGIT_GRPC_PORT OPENGIT_HTTPS_PORT OPENGIT_SSH_PORT OPENGIT_WEB_PORT
export WEB_ORIGIN="https://127.0.0.1:$port"
base=(docker compose -p "$project" -f "$templates/compose.yaml")
compose() { "${base[@]}" -f "$templates/compose.import.yaml" "$@"; }
cleanup() {
  local result=$?
  if [[ -n ${proxy:-} ]]; then kill "$proxy" 2>/dev/null || true; wait "$proxy" || true; fi
  "${base[@]}" down -v --remove-orphans >/dev/null 2>&1 || { echo "cleanup failed: $project" >&2; result=1; }
  if [[ -n ${import_owned:-} ]]; then
    docker run --rm --network none --user 0 --entrypoint chown -v "$WEB_IMPORT_ROOT:/import" \
      "$OPENGIT_IMAGE" -R "$(id -u):$(id -g)" /import/socket /import/work || result=1
  fi
  rm -rf "$work"
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
og() { "$og_bin" --host "127.0.0.1:$OPENGIT_GRPC_PORT" --ca "$work/secrets/ca.crt" "$@"; }
web() { curl --silent --show-error --noproxy '*' --max-time 12 --cacert "$work/secrets/ca.crt" -b "$work/cookies" "$@"; }
expect_status() {
  local status start=$SECONDS
  while (( SECONDS - start < 60 )); do
    status=$(web -o /dev/null -w '%{http_code}' "$WEB_ORIGIN/api/$1" 2>/dev/null || true)
    if [[ $status == "$2" ]]; then echo "$1 $status after $((SECONDS-start))s"; return; fi
    sleep 1
  done
  echo "$1 expected $2, received $status" >&2; return 1
}
check_worker() {
  for _ in {1..20}; do
    if compose exec -T web node -e '
      const peer=require("node:net").createConnection(process.env.WEB_IMPORT_SOCKET);
      peer.setTimeout(3000,()=>process.exit(1));
      peer.on("error",()=>process.exit(1));
      let data=""; peer.on("data",chunk=>data+=chunk);
      peer.on("end",()=>process.exit(JSON.parse(data).ok===true?0:1));
      peer.end(JSON.stringify({action:"health"})+"\n");'; then return; fi
    sleep 1
  done
  return 1
}
mkdir -p "$work/config" "$work/logs" "$WEB_IMPORT_ROOT"/{socket,work}
# 宿主机父目录保持 0700。只将两个空子目录分别交给容器 UID 1001。
docker run --rm --network none --user 0 --entrypoint chown -v "$WEB_IMPORT_ROOT:/import" \
  "${OPENGIT_IMAGE:?set OPENGIT_IMAGE}" 1001:1001 /import/socket /import/work
import_owned=1
sh "$templates/init-local.sh" "$work/secrets"
cat >"$work/nginx.conf" <<CONFIG
worker_processes 1;
pid "$work/nginx.pid";
error_log stderr warn;
events { worker_connections 128; }
http {
  access_log off;
  client_body_temp_path client_body;
  proxy_temp_path proxy;
  fastcgi_temp_path fastcgi;
  uwsgi_temp_path uwsgi;
  scgi_temp_path scgi;
  server {
    listen 127.0.0.1:$port ssl;
    ssl_certificate "$work/secrets/tls.crt";
    ssl_certificate_key "$work/secrets/tls.key";
    location / {
      proxy_pass http://127.0.0.1:$OPENGIT_WEB_PORT;
      proxy_http_version 1.1;
      proxy_set_header Host \$http_host;
      proxy_set_header X-Forwarded-Proto https;
      proxy_buffering off;
    }
  }
}
CONFIG
nginx -e stderr -p "$work/" -c nginx.conf -g 'daemon off;' &
proxy=$!
"${base[@]}" -f "$templates/compose.init.yaml" up -d --wait --wait-timeout 90 opengit
og auth activate alice --email alice@example.test <"$work/secrets/bootstrap" >/dev/null
og auth token create platform --role 5 --service --ttl 1800 --output "$work/platform" >/dev/null
og auth token create browser --role 5 --ttl 1800 --output "$work/browser" >/dev/null
OPENGIT_PLATFORM_TASK_TOKEN=$(cat "$work/platform")
export OPENGIT_PLATFORM_TASK_TOKEN
compose up -d --wait --wait-timeout 100
check_worker
expect_status ready 200
api=$WEB_ORIGIN/api
repo=$api/repos/alice/demo
handbook=$WEB_ORIGIN/docs/validation.html
test "$(web -o /dev/null -w '%{http_code}' "$handbook")" = 307
csrf() {
  web -f -c "$work/cookies" "$api/auth/csrf" | jq -er '.data.token' >"$work/csrf"
  printf 'x-csrf-token: %s\nOrigin: %s\n' "$(cat "$work/csrf")" "$WEB_ORIGIN" >"$work/proof"
}
csrf
test "$(web -o /dev/null -w '%{http_code}' -H "Origin: $WEB_ORIGIN" -d '{}' "$api/auth/session")" = 403
jq -n --rawfile token "$work/browser" '{token:($token|rtrimstr("\n"))}' |
  web -f -c "$work/cookies" -H @"$work/proof" -H 'content-type: application/json' --data-binary @- "$api/auth/session" | jq -e '.data.login=="alice"'
awk '$4=="TRUE" && $6=="__Host-opengit_session" && $1 ~ /^#HttpOnly_/ {ok=1} END {exit !ok}' "$work/cookies"
web -f -D "$work/headers" "$handbook" > "$work/validation.html"
grep -iq '^cache-control: private, no-store' "$work/headers"
cmp "$root/target/mdbook/validation.html" "$work/validation.html"
echo "authenticated handbook matches the checked mdBook output"
csrf
og repo create demo --add-readme >/dev/null
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0
export GIT_SSL_CAINFO="$work/secrets/ca.crt" GIT_ASKPASS="$work/askpass"
printf '#!/bin/sh\ncat "%s/browser"\n' "$work" >"$work/askpass"
chmod 700 "$work/askpass"
git clone -q "https://alice@127.0.0.1:$OPENGIT_HTTPS_PORT/alice/demo.git" "$work/https"
git -C "$work/https" -c user.name=alice -c user.email=alice@example.test commit -q --allow-empty -m "HTTPS"
git -C "$work/https" push -q
ssh-keygen -t ed25519 -N '' -q -f "$work/identity"
og ssh-key add "$work/identity.pub" -t temporary >/dev/null
export GIT_SSH_COMMAND="ssh -F /dev/null -i $work/identity -o IdentitiesOnly=yes -o BatchMode=yes -o UserKnownHostsFile=$work/known_hosts -o StrictHostKeyChecking=accept-new"
git clone -q "ssh://git@127.0.0.1:$OPENGIT_SSH_PORT/alice/demo.git" "$work/ssh"
test "$(git -C "$work/https" rev-parse HEAD)" = "$(git -C "$work/ssh" rev-parse HEAD)"
git -C "$work/ssh" -c user.name=alice -c user.email=alice@example.test commit -q --allow-empty -m "SSH"
git -C "$work/ssh" push -q
git -C "$work/https" fetch -q
test "$(git -C "$work/ssh" rev-parse HEAD)" = "$(git -C "$work/https" rev-parse FETCH_HEAD)"
echo "secure cookie, CSRF and Git read/write passed"
web -f "$repo/events/history" >"$work/history"
epoch=$(jq -er '.meta.epoch' "$work/history")
cursor=$(jq -er '.data.events[-1].id' "$work/history")
openssl rand 4096 > "$work/file"
hash=$(shasum -a 256 "$work/file" | awk '{print $1}')
asset=$(web -f -H @"$work/proof" -H 'x-attachment-size: 4096' -H 'x-attachment-name: rc.bin' \
  -H "x-attachment-sha256: $hash" --data-binary @"$work/file" "$repo/issues/attachments" | jq -er '.data.attachment.id')
create_issue() {
  web -f -H @"$work/proof" -H 'content-type: application/json' -H 'idempotency-key: rc-test-1' \
    --data "{\"title\":\"rc\",\"body\":\"verified\",\"attachmentIds\":[\"$asset\"]}" "$repo/issues" |
    jq -e --arg id "$asset" '(.data.item.number|tostring)=="1" and .data.item.attachments[0].id==$id'
}
create_issue
compose restart importer web
expect_status ready 200
check_worker
web -f "$api/account/profile" | jq -e '.data.login=="alice"'
create_issue
web -f "$repo/issues" | jq -e '(.data.items|length)==1'
web -f "$repo/issues/attachments/$asset" >"$work/recovered"
cmp "$work/file" "$work/recovered"
web -f "$repo/events/history?after=$cursor&epoch=$epoch" >"$work/events"
id=$(jq -er --arg epoch "$epoch" 'select(.meta.epoch==$epoch) | .data.events[0].id' "$work/events")
status=0
web -f -N --max-time 4 -H "Last-Event-ID: $cursor" "$repo/events?epoch=$epoch" >"$work/replay" 2>"$work/error" || status=$?
[[ $status == 0 || $status == 28 ]]
grep -Fxq "id: $id" "$work/replay"
echo "importer, session, idempotency, attachment and SSE replay confirmed ($cursor -> $id)"
OPENGIT_COMPATIBLE_VERSION=0.0.0 compose up -d --no-deps web
expect_status live 200
expect_status ready 503
compose up -d --wait --wait-timeout 90
expect_status ready 200
web -f "$api/account/profile" | jq -e '.data.login=="alice"'
echo "HTTPS acceptance passed"
