#!/bin/sh
# [INPUT]: 目标平台的 release 输出、protoc 和离线使用文档
# [OUTPUT]: 带认证和集群指南、独立协议、协作与运维文档、部署模板与 SHA-256 校验清单的离线包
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
cp "$dir/og" "$dir/opengit" "$dir/git-remote-opengit" "$tmp/$name/bin/"
# 在包中展开同包消息，保持单文件下载和编译。构建描述符时只使用交付物。
awk -F '"' '
    /^import "[a-z]+[.]proto";$/ {
        file = "proto/" $2
        while ((status = getline line < file) > 0)
            if (line !~ /^(syntax |package )/) print line
        if (status < 0) exit 1
        close(file)
        next
    }
    { print }
' proto/opengit.proto > "$tmp/$name/proto/opengit.proto"
(cd "$tmp/$name/proto" && protoc -I . --include_imports --include_source_info \
    --descriptor_set_out=opengit.protoset opengit.proto)
# 白名单复制部署文件。密钥、配置和本地构建输出均不属于离线包。
chart=deploy/helm/opengit
mkdir -p "$tmp/$name/$chart/templates"
cp deploy/compose.yaml deploy/compose.backup.yaml deploy/compose.init.yaml deploy/compose.postgres.yaml deploy/init-local.sh "$tmp/$name/deploy/"
cp "$chart/Chart.yaml" "$chart/values.yaml" "$chart/.helmignore" "$tmp/$name/$chart/"
cp "$chart/templates/service.yaml" "$chart/templates/statefulset.yaml" "$tmp/$name/$chart/templates/"
cp docs/reviews.md docs/mirrors.md docs/webhooks.md docs/forum.md docs/wiki.md docs/snippets.md docs/history.md "$tmp/$name/docs/"
cp docs/restore-repo.md docs/upkeep.md docs/projects.md docs/discovery.md docs/org.md docs/relations.md "$tmp/$name/docs/"
cp docs/database.md docs/policy.md docs/lfs.md docs/deploy.md docs/cli.md docs/operations.md docs/compatibility.md "$tmp/$name/docs/"
cp docs/auth.md docs/cluster.md "$tmp/$name/docs/"
cp packaging/opengit-archive.sh "$tmp/$name/bin/"
cp docs/metrics.md docs/archive.md docs/concurrency.md docs/queue.md "$tmp/$name/docs/"
cp packaging/Containerfile README.md "$tmp/$name/"
(cd "$tmp/$name" && shasum -a 256 bin/* proto/* docs/* Containerfile README.md deploy/*.yaml deploy/*.sh "$chart"/*.yaml "$chart"/.helmignore "$chart"/templates/*.yaml > SHA256SUMS)
COPYFILE_DISABLE=1 tar -C "$tmp" -czf "target/$name.tar.gz" "$name"
printf '%s\n' "target/$name.tar.gz"
