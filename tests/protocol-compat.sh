#!/usr/bin/env bash
# [INPUT]: 1.17 固定 Git 提交、当前工作区源码和当前版本的可选 Cargo 测试参数。
# [OUTPUT]: 旧版 og 和 Git 适配器到当前服务，以及当前客户端到旧版服务的双向回归。
# [POS]: 只从 Git 历史读取源码，旧版构建产物和运行数据与当前版本隔离。
# [PROTOCOL]: Update this header on change, then check AGENTS.md

set -euo pipefail
cd "$(dirname "$0")/.."
baseline=6a714a95d4eb644fbff2d53aaaf2f8af9c02f6e4
if ! git cat-file -e "$baseline^{commit}" 2>/dev/null; then
    echo "缺少 1.17 基线 $baseline，请先获取该提交的 Git 历史。" >&2
    exit 1
fi
build="$PWD/target/compat-1.17"
mkdir -p "$build"
src=$(mktemp -d "$build/src.XXXXXX")
trap 'rm -rf "$src"' EXIT
git archive "$baseline" Cargo.toml Cargo.lock crates proto src | tar -x -C "$src"
protoc -I "$src/proto" --include_imports --descriptor_set_out="$src/baseline.protoset" "$src/proto/opengit.proto"
cmp "$src/baseline.protoset" crates/proto/opengit-1.17.protoset
cargo build --locked --manifest-path "$src/Cargo.toml" --target-dir "$build" \
    --bin opengit --bin og --bin git-remote-opengit
OPENGIT_TEST_LEGACY_BIN="$build/debug" cargo test --locked "$@" --test journeys \
    protocol_matrix::cross_version -- --ignored --exact | tee "$src/test.log"
grep -q '^test result: ok. 1 passed; 0 failed; 0 ignored;' "$src/test.log" || {
    echo "双向兼容测试未执行，请检查测试名和筛选条件。" >&2
    exit 1
}
