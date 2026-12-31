#!/usr/bin/env bash
# [INPUT]: 本地 Linux Git 工具镜像、Cargo 的 journeys 构建清单与同批次服务程序。
# [OUTPUT]: 核实架构、cgroup v2 硬限制、二进制摘要和逐项测试结果的日志。
# [POS]: 仅在无外部网络的临时容器运行元数据、1 GiB Git 和索引基准。
# [PROTOCOL]: Update this header on change, then check AGENTS.md

set -euo pipefail
if (( $# < 2 || $# > 3 )); then
    echo "usage: $0 IMAGE CARGO_JSONL [all|metadata|git|search|smoke]" >&2
    echo 'cargo test --release --locked --target TARGET --test journeys --no-run --message-format=json-render-diagnostics > build.jsonl' >&2
    exit 2
fi

case "${3:-all}" in
    all) tests=(budget::resource_budget budget::big_git search_load::indexed_search) ;;
    metadata) tests=(budget::resource_budget) ;;
    git) tests=(budget::big_git) ;;
    search) tests=(search_load::indexed_search) ;;
    smoke) tests=(load::metadata_load) ;;
    *) echo 'unknown benchmark' >&2; exit 2 ;;
esac

case "$(docker info --format '{{.Architecture}}')" in
    aarch64|arm64) arch=arm64 ;;
    x86_64|amd64) arch=amd64 ;;
    *) echo 'unsupported Docker daemon architecture' >&2; exit 2 ;;
esac
image=$(docker image inspect --format '{{.Id}}' "$1")
[[ "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")" == "linux/$arch" ]] || {
    echo 'use a native Linux image for the Docker daemon' >&2
    exit 2
}
printf 'image=%s platform=linux/%s\n' "$image" "$arch"

# cargo 把服务和 Git 适配器的绝对路径写进测试程序，只挂载三个只读文件。
journeys=$(python3 - "$2" "$arch" <<'PY'
import json
import sys
from pathlib import Path

artifacts = {}
finished = False
with open(sys.argv[1], encoding="utf-8") as stream:
    for line in stream:
        event = json.loads(line)
        if event["reason"] == "build-finished":
            finished = event["success"]
        if event["reason"] == "compiler-artifact" and event.get("executable"):
            artifacts[event["target"]["name"]] = Path(event["executable"])
if not finished or "journeys" not in artifacts:
    sys.exit("missing successful journeys build")
if "opengit" not in artifacts:
    sys.exit("missing opengit executable in Cargo build")
test = artifacts["journeys"]
release = artifacts["opengit"].parent
if not test.is_absolute() or release.name != "release" or release not in test.parents:
    sys.exit("expected journeys and opengit under the same absolute release directory")
for name in ("opengit", "git-remote-opengit"):
    if artifacts.get(name) != release / name:
        sys.exit(f"missing matching {name} binary")
# Docker 可透明模拟其他架构。拒绝借用模拟结果作为原生资源证据。
machine = {"arm64": 183, "amd64": 62}[sys.argv[2]]
for path in (test, release / "opengit", release / "git-remote-opengit"):
    with path.open("rb") as binary:
        header = binary.read(20)
    if header[:6] != b"\x7fELF\x02\x01" or int.from_bytes(header[18:20], "little") != machine:
        sys.exit(f"not a native Linux executable: {path.name}")
print(test)
print(release)
PY
)
release=${journeys##*$'\n'}
journeys=${journeys%$'\n'*}
mounts=()
for file in "$journeys" "$release/opengit" "$release/git-remote-opengit"; do
    [[ -f "$file" && -x "$file" ]] || { echo "missing $file" >&2; exit 2; }
    mounts+=(--mount "type=bind,source=$file,target=$file,readonly")
done
docker run --rm -i --pull never --platform "linux/$arch" --network none --cpus 2 \
    --memory 2g --memory-swap 2g --user 65534:65534 --security-opt no-new-privileges \
    --cap-drop ALL --workdir /tmp --entrypoint /usr/bin/env "${mounts[@]}" "$image" \
    -i HOME=/tmp PATH=/usr/bin:/bin /bin/sh -se -- "$journeys" "$release" "${tests[@]}" <<'RUN'
set -eu
test_bin=$1
release=$2
shift 2
uname -smr
git --version
df -kPT /tmp
ps -o rss= -p "$$" >/dev/null
test -r /proc/self/status
cpu=$(cat /sys/fs/cgroup/cpu.max)
memory=$(cat /sys/fs/cgroup/memory.max)
swap=$(cat /sys/fs/cgroup/memory.swap.max)
echo "cpu.max=$cpu memory.max=$memory memory.swap.max=$swap"
test "${cpu% *}" -eq "$((2 * ${cpu#* }))"
test "$memory" = 2147483648
test "$swap" = 0
sha256sum "$test_bin" "$release/opengit" "$release/git-remote-opengit"
for name do
    date -u
    if test "$name" = budget::big_git; then
        test "$(df -kP /tmp | awk 'NR == 2 {print $4}')" -ge 6291456
    fi
    "$test_bin" --ignored --exact "$name" --list | grep -Fx "$name: test"
    # libtest 的过滤条件不匹配时也返回成功，复核执行数量。
    if ! summary=$("$test_bin" --ignored --exact "$name" --nocapture); then
        printf '%s\n' "$summary" >&2
        exit 1
    fi
    printf '%s\n' "$summary"
    printf '%s\n' "$summary" | grep -q '^test result: ok\. 1 passed; 0 failed; 0 ignored;'
done
date -u
RUN
