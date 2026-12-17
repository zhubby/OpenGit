#!/bin/sh
# [INPUT]: 目标平台的 release 输出、protoc 和项目文档
# [OUTPUT]: 带 SHA-256 校验清单的离线包
# [POS]: 从项目根目录执行，排除运行数据与用户凭证
# [PROTOCOL]: Update this header on change, then check AGENTS.md
set -eu
platform=${1:?provide target triple}
dir=target/$platform/release
version=$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml)
name="opengit-$version-$platform"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/$name/bin" "$tmp/$name/docs" "$tmp/$name/proto"
cp "$dir/og" "$dir/opengit" "$dir/git-remote-opengit" "$dir/git-remote-odyssey" "$tmp/$name/bin/"
cp proto/opengit.proto "$tmp/$name/proto/"
protoc -I proto --include_imports --include_source_info \
  --descriptor_set_out="$tmp/$name/proto/opengit.protoset" proto/opengit.proto
cp docs/cli.md docs/operations.md docs/compatibility.md "$tmp/$name/docs/"
cp packaging/Containerfile README.md "$tmp/$name/"
(cd "$tmp/$name" && shasum -a 256 bin/* proto/* docs/* Containerfile README.md > SHA256SUMS)
COPYFILE_DISABLE=1 tar -C "$tmp" -czf "target/$name.tar.gz" "$name"
printf '%s\n' "target/$name.tar.gz"
