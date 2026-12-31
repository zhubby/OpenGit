#!/bin/sh
# [INPUT]: 本地 Core 与 Web 镜像、Compose、Helm、jq 和可选的 PostgreSQL 镜像
# [OUTPUT]: 两种部署的挂载与缺失路径拒绝检查、首次激活与账号邮箱回读、在线备份、巡检、重建和数据库断连恢复校验
# [POS]: 使用随机命名的临时项目和本地凭据，不访问 Kubernetes 集群
# [PROTOCOL]: Update this header on change, then check AGENTS.md

set -eu
umask 077
export OPENGIT_IMAGE="${1:?provide local image}"
export OPENGIT_VOLUME=data
export OPENGIT_BIND=127.0.0.1 OPENGIT_GRPC_PORT=0 OPENGIT_HTTPS_PORT=0 OPENGIT_SSH_PORT=0 OPENGIT_WEB_PORT=0 OPENGIT_TLS_HOST=localhost
tmp=$(mktemp -d)
export OPENGIT_SECRETS_DIR="$tmp/secrets"
project="og-$(openssl rand -hex 10)"
chart=deploy/helm/opengit
mode=sqlite
# 仅测试进程使用短期备份卷，随容器销毁。独立核对正式挂载配置。
cat > "$tmp/snapshot.yaml" <<'YAML'
services:
  opengit:
    environment:
      OPENGIT_BACKUP_DIR: /backups
    tmpfs:
      - /backups:mode=0700,uid=65532,gid=65532,size=128m
YAML
compose() {
    if [ "$mode" = postgres ]; then
        docker compose -p "$project" -f deploy/compose.yaml -f deploy/compose.postgres.yaml -f "$tmp/db.yaml" -f "$tmp/snapshot.yaml" "$@"
    else
        docker compose -p "$project" -f deploy/compose.yaml -f "$tmp/snapshot.yaml" "$@"
    fi
}
cleanup() {
    compose down --volumes
    rm -rf "$tmp"
}
trap cleanup EXIT
helm lint --strict "$chart"
helm template ci "$chart" > "$tmp/sqlite.yaml"
grep -F 'value: "sqlite"' "$tmp/sqlite.yaml"
if grep -F 'OPENGIT_DATABASE_URL' "$tmp/sqlite.yaml"; then exit 1; fi
helm template ci "$chart" --set database.mode=postgres --set database.existingSecret=ci-db \
    --set bootstrap.existingSecret=ci-bootstrap --set persistence.existingClaim=ci-data > "$tmp/postgres.yaml"
for value in 'value: "postgres"' /database/database.url /database/ca.crt ci-db ci-bootstrap ci-data; do
    grep -Fq "$value" "$tmp/postgres.yaml"
done
if helm template ci "$chart" --set database.mode=other >/dev/null 2>&1 ||
   helm template ci "$chart" --set database.mode=postgres --set-string database.existingSecret= >/dev/null 2>&1; then
    echo 'Helm accepted an invalid database configuration' >&2
    exit 1
fi
compose -f deploy/compose.postgres.yaml -f deploy/compose.init.yaml config --format json > "$tmp/init.json"
jq -e '.services.opengit |
    .environment.OPENGIT_DATABASE == "postgres" and
    .environment.OPENGIT_DATABASE_URL == null and
    .environment.OPENGIT_DATABASE_URL_FILE == "/run/secrets/database" and
    (.secrets | map(.source) | sort == ["bootstrap","ca","cert","database","database-ca","key"])' "$tmp/init.json"
OPENGIT_VOLUME="$tmp/volume" docker compose -f deploy/compose.yaml config --format json > "$tmp/bind.json"
jq -e '.services.opengit | .environment.OPENGIT_DATABASE == "sqlite" and
    .environment.OPENGIT_DATABASE_URL_FILE == null and .environment.OPENGIT_DATA == "/var/lib/opengit/data" and
    .volumes[0].type == "bind" and .volumes[0].target == "/var/lib/opengit"' "$tmp/bind.json"

mkdir "$tmp/external"
OPENGIT_BACKUP_DIR="$tmp/external" docker compose -f deploy/compose.yaml -f deploy/compose.backup.yaml config --format json > "$tmp/backup.json"
jq -e '.services.opengit | .environment.OPENGIT_BACKUP_DIR == "/backups" and
    any(.volumes[]; .type == "bind" and .target == "/backups")' "$tmp/backup.json"
helm template ci "$chart" --set backup.existingClaim=ci-backup --set maintenance.verifyIntervalSeconds=31536000 > "$tmp/backup.yaml"
grep -Fq 'ci-backup' "$tmp/backup.yaml"
grep -Fq 'value: "31536000"' "$tmp/backup.yaml"
if helm template ci "$chart" --set backup.existingClaim=ci-data --set persistence.existingClaim=ci-data >/dev/null 2>&1; then
    echo 'Helm accepted a shared data and backup volume' >&2
    exit 1
fi

# Compose 的 JSON 可能省略值为 false 的字段。实测现有目录可挂载，缺失目录不会被创建。
check_backup_mount() {
    directory=$1
    shift
    OPENGIT_BACKUP_DIR="$directory" docker compose -p "$project" -f deploy/compose.yaml -f deploy/compose.backup.yaml \
        run --no-deps --rm --entrypoint test opengit "$@"
}

check_database_outage() {
    # 临时数据库仅在本项目网络内可见。只重启数据库，要求 Core 和 Web 自行恢复。
    before=$(compose ps -q opengit)
    restarts=$(docker inspect -f '{{.RestartCount}}' "$before")
    compose stop db
    compose exec -T web node -e '
      (async () => {
        for (const [route, expected] of [["live", 200], ["ready", 503]]) {
          const response = await fetch("http://127.0.0.1:3000/api/" + route, {signal: AbortSignal.timeout(10000)});
          console.log("database offline", route, response.status);
          if (response.status !== expected) process.exit(1);
        }
      })().catch(() => process.exit(1))'
    start=$(date +%s)
    compose start db
    until compose exec -T web node -e '
      fetch("http://127.0.0.1:3000/api/ready", {signal: AbortSignal.timeout(10000)})
        .then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))'; do
        test "$(($(date +%s) - start))" -lt 60 || return 1
        sleep 1
    done
    test "$before" = "$(compose ps -q opengit)"
    test "$restarts" = "$(docker inspect -f '{{.RestartCount}}' "$before")"
    compose exec -T db psql -U postgres -Atc "SELECT count(*) FROM repos WHERE name='demo'" | grep -qx 1
    echo "database recovered in $(($(date +%s) - start))s"
}

exercise() {
    compose -f deploy/compose.init.yaml up --wait --wait-timeout 90
    compose exec -T opengit og auth activate alice --email alice@example.com --host localhost:50051 < "$OPENGIT_SECRETS_DIR/bootstrap"
    compose exec -T opengit og auth email --json > "$tmp/account.json"
    jq -e '.email == "alice@example.com" and .placeholder == false' "$tmp/account.json"
    compose exec -T opengit og repo create demo --add-readme
    compose exec -T opengit og admin maintenance --json > "$tmp/check.json"
    jq -e '.completed == 1 and .failed == 0 and .skipped == 0' "$tmp/check.json"
    compose exec -T opengit og admin backup ci --json > "$tmp/backup-result.json"
    compose exec -T opengit sha256sum /backups/ci/manifest.json > "$tmp/sum"
    test "$(jq -er .manifest_sha256 "$tmp/backup-result.json")" = "$(awk '{print $1}' "$tmp/sum")"
    compose exec -T opengit sha256sum /var/lib/opengit/data/ssh_host_ed25519_key > "$tmp/host"
    compose up --wait --wait-timeout 90
    compose exec -T opengit test ! -e /run/secrets/bootstrap
    compose exec -T opengit sha256sum /var/lib/opengit/data/ssh_host_ed25519_key > "$tmp/after"
    cmp "$tmp/host" "$tmp/after"
    compose exec -T opengit og health --host localhost:50051 --json > "$tmp/health.json"
    version=$(compose exec -T opengit og --version | awk '{print $2}')
    jq -e --arg mode "$mode" --arg version "$version" \
        '.ready and .database == $mode and .schema_version == 35 and .version == $version' "$tmp/health.json"
    compose exec -T opengit test -d /var/lib/opengit/data/repos
    if [ "$mode" = postgres ]; then
        compose exec -T opengit test -s /var/lib/opengit/data/postgres.id
        compose exec -T opengit test ! -e /var/lib/opengit/data/meta.db
        compose exec -T db psql -U postgres -Atc 'SELECT count(*) FROM repos' > "$tmp/count"
        grep -qx 1 "$tmp/count"
        check_database_outage
    else
        compose exec -T opengit test -s /var/lib/opengit/data/meta.db
        compose exec -T opengit test ! -e /var/lib/opengit/data/postgres.id
    fi
    compose stop opengit
    compose run --no-deps --rm opengit migrate
    compose run --no-deps --rm opengit verify
}

sh deploy/init-local.sh "$OPENGIT_SECRETS_DIR"
touch "$tmp/external/marker"
chmod 0755 "$tmp/external"
chmod 0444 "$tmp/external/marker"
check_backup_mount "$tmp/external" -f /backups/marker
if check_backup_mount "$tmp/missing" -d /backups || [ -e "$tmp/missing" ]; then
    echo 'Compose unexpectedly mounted or created a missing backup directory' >&2
    exit 1
fi
exercise
if [ -z "${2:-}" ]; then exit 0; fi
compose down --volumes

# 使用独立的测试 CA 和 DNS 名，确保服务验证数据库证书。数据库端口只在项目网络内开放。
export OPENGIT_TEST_POSTGRES_IMAGE="$2"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
    -keyout "$tmp/ca.key" -out "$OPENGIT_SECRETS_DIR/database-ca.crt" -days 1 \
    -subj '/CN=test database CA' -addext 'basicConstraints=critical,CA:TRUE'
openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
    -keyout "$tmp/db.key" -out "$tmp/db.csr" -subj '/CN=db'
printf '%s\n' 'subjectAltName=DNS:db' 'extendedKeyUsage=serverAuth' > "$tmp/extensions"
openssl x509 -req -in "$tmp/db.csr" -CA "$OPENGIT_SECRETS_DIR/database-ca.crt" \
    -CAkey "$tmp/ca.key" -set_serial 1 -days 1 -extfile "$tmp/extensions" -out "$tmp/db.crt"
openssl rand -hex 32 > "$tmp/password"
printf 'postgresql://postgres:%s@db/postgres?sslmode=require\n' "$(cat "$tmp/password")" > "$OPENGIT_SECRETS_DIR/database.url"
chmod 0444 "$tmp/password" "$tmp/db.crt" "$OPENGIT_SECRETS_DIR"/database*
cat > "$tmp/db.yaml" <<'YAML'
services:
  opengit:
    depends_on:
      db:
        condition: service_healthy
  db:
    image: "${OPENGIT_TEST_POSTGRES_IMAGE}"
    pull_policy: never
    environment:
      POSTGRES_PASSWORD_FILE: /run/secrets/pg-password
    entrypoint: ["sh", "-ec"]
    command:
      - |
        cp /run/secrets/pg-key /tmp/db.key
        chmod 0600 /tmp/db.key
        chown postgres /tmp/db.key
        exec docker-entrypoint.sh postgres -c ssl=on -c ssl_key_file=/tmp/db.key -c ssl_cert_file=/run/secrets/pg-cert
    healthcheck:
      test: ["CMD", "pg_isready", "-h", "127.0.0.1", "-U", "postgres"]
      interval: 2s
      retries: 30
    secrets: [pg-key, pg-cert, pg-password]
secrets:
  pg-key:
    file: "${OPENGIT_SECRETS_DIR}/../db.key"
  pg-cert:
    file: "${OPENGIT_SECRETS_DIR}/../db.crt"
  pg-password:
    file: "${OPENGIT_SECRETS_DIR}/../password"
YAML
mode=postgres
exercise
