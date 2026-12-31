#!/bin/sh
# [INPUT]: OpenSSL 和尚不存在的本地密钥目录
# [OUTPUT]: 开发 CA、回环及隔离 Compose 服务证书和一次性激活密钥
# [POS]: 仅供 Compose 和端口转发测试。拒绝覆盖已有目录
# [PROTOCOL]: Update this header on change, then check AGENTS.md

set -eu
umask 077
dir=${1:-"$(dirname "$0")/secrets"}
mkdir -m 700 "$dir"
cd "$dir"
trap 'rm -f ca.key server.csr extensions' EXIT
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
  -keyout ca.key -out ca.crt -days 30 -subj '/CN=OpenGit local CA' \
  -addext 'basicConstraints=critical,CA:TRUE'
openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
  -keyout tls.key -out server.csr -subj '/CN=localhost'
printf '%s\n' 'subjectAltName=DNS:localhost,IP:127.0.0.1,DNS:core.test' 'extendedKeyUsage=serverAuth' > extensions
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -set_serial 1 \
  -days 30 -extfile extensions -out tls.crt
openssl rand -hex 32 > bootstrap
openssl rand -base64 32 | tr -d '\n' > web-session.key
# 仅属主可进入父目录。Compose 单独挂载文件，容器内由非特权用户读取。
chmod 0444 ca.crt tls.crt tls.key bootstrap web-session.key
