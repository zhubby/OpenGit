#!/bin/sh
# [INPUT]: 构建后的镜像和目标 CPU 架构
# [OUTPUT]: 容器权限、无 Git 依赖、启动、优雅退出及离线数据校验结果
# [POS]: 在隔离网络和临时文件系统内检查实际发布镜像
# [PROTOCOL]: Update this header on change, then check AGENTS.md
set -eu
image=${1:?provide image}
arch=${2:?provide architecture}
test "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")" = "linux/$arch"
docker run --rm --platform "linux/$arch" --network none --entrypoint sh "$image" -ec '
    test "$(id -u)" = 65532
    if command -v git >/dev/null; then exit 1; fi
    og --version
    command -v git-remote-opengit
    command -v git-remote-odyssey
    test -s /usr/share/opengit/opengit.proto
    test -s /usr/share/opengit/opengit.protoset
    export OPENGIT_BOOTSTRAP=$(cat /proc/sys/kernel/random/uuid)
    OPENGIT_GIT_HTTP_LISTEN=127.0.0.1:8443 OPENGIT_GIT_SSH_LISTEN=127.0.0.1:2222 PATH=/nonexistent /usr/local/bin/opengit >/tmp/startup &
    pid=$!
    for i in $(seq 1 100); do
        if grep -q "^opengit 127.0.0.1:50051 http=127.0.0.1:8443 ssh=127.0.0.1:2222$" /tmp/startup; then
            OPENGIT_CONFIG_DIR=/tmp/og og health --host 127.0.0.1:50051 --plaintext --json | grep -q "\"ready\":true"
            kill -TERM "$pid"
            wait "$pid"
            PATH=/nonexistent /usr/local/bin/opengit verify
            exit 0
        fi
        kill -0 "$pid"
        sleep 0.1
    done
    exit 1
'
