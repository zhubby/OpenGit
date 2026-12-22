#!/usr/bin/env bash
# [INPUT]: 仓库根目录的完整 proto、protoc 25.3 和固定版本的 Go 生成器。
# [OUTPUT]: opengit/v1 中的消息及 gRPC 绑定，--check 仅比较生成结果。
# [POS]: 仅从 OpenGit 源码仓运行。SDK 使用者无需安装生成工具。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
set -euo pipefail
export LC_ALL=C
if (( $# > 1 )) || [[ $# == 1 && $1 != --check ]]; then
  echo "用法：bash sdk/go/generate.sh [--check]" >&2
  exit 2
fi

check_version() {
  local actual
  actual=$("$1" --version)
  if [[ $actual != "$2" ]]; then
    printf '需要 %s，当前为 %s\n' "$2" "$actual" >&2
    exit 1
  fi
}
protoc=${PROTOC:-protoc}
check_version "$protoc" 'libprotoc 25.3'
check_version protoc-gen-go 'protoc-gen-go v1.31.0'
check_version protoc-gen-go-grpc 'protoc-gen-go-grpc 1.5.1'

sdk=$(cd "$(dirname "$0")" && pwd)
src="$sdk/../../proto"
out="$sdk/opengit/v1"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/opengit-go.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT

# 所有文件共用 opengit.v1。映射只影响 Go 的导入路径和包名。
flags=()
files=("$src"/*.proto)
for file in "${files[@]}"; do
  mapping="M${file##*/}=github.com/zhubby/OpenGit/sdk/go/opengit/v1;opengitv1"
  flags+=("--go_opt=$mapping" "--go-grpc_opt=$mapping")
done
"$protoc" -I "$src" --go_out="$tmp" --go_opt=paths=source_relative \
  --go-grpc_out="$tmp" --go-grpc_opt=paths=source_relative "${flags[@]}" "${files[@]}"

shopt -s nullglob
if [[ ${1:-} == --check ]]; then
  changed=0
  for file in "$tmp"/*.pb.go; do
    if ! cmp -s "$file" "$out/${file##*/}"; then
      echo "缺失或内容不符：${file##*/}" >&2
      changed=1
    fi
  done
  for file in "$out"/*.pb.go; do
    if [[ ! -f "$tmp/${file##*/}" ]]; then
      echo "不再生成：${file##*/}" >&2
      changed=1
    fi
  done
  if (( changed )); then
    echo "请在仓库根目录执行 bash sdk/go/generate.sh 并提交生成结果。" >&2
    exit 1
  fi
  exit 0
fi

mkdir -p "$out"
cp "$tmp"/*.pb.go "$out/"
for file in "$out"/*.pb.go; do
  if [[ ! -f "$tmp/${file##*/}" ]]; then
    rm -- "$file"
  fi
done
