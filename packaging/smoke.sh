#!/bin/sh
# [INPUT]: 构建后的镜像和目标 CPU 架构
# [OUTPUT]: 容器权限、Git、启动、优雅退出及离线数据校验结果
# [POS]: 在隔离网络和临时文件系统内检查实际发布镜像
# [PROTOCOL]: Update this header on change, then check AGENTS.md
set -eu
image=${1:?provide image}
arch=${2:?provide architecture}
test "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")" = "linux/$arch"
docker run --rm --platform "linux/$arch" --network none --entrypoint sh "$image" -ec '
    test "$(id -u)" = 65532
    git --version
    command -v git-remote-odyssey
    test -s /usr/share/odyssey/odyssey.proto
    export ODYSSEY_BOOTSTRAP=$(cat /proc/sys/kernel/random/uuid)
    odyssey >/tmp/startup &
    pid=$!
    for i in $(seq 1 100); do
        if grep -q "^odyssey 127.0.0.1:50051$" /tmp/startup; then
            kill -TERM "$pid"
            wait "$pid"
            odyssey verify
            exit 0
        fi
        kill -0 "$pid"
        sleep 0.1
    done
    exit 1
'
