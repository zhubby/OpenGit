<!--
[INPUT]: OpenGit 服务、og 客户端、Git 适配器和品牌标志。
[OUTPUT]: 英文项目简介、候选与正式版本区分、本机启动、首次激活、账号邮箱与 mdBook 手册入口和构建步骤。
[POS]: 源码仓库与离线包共用的快速入门。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

<p align="center">
  <img src="web/public/brand/opengit-logo.png" width="96" height="96" alt="OpenGit logo">
</p>
<h1 align="center">OpenGit</h1>
<p align="center">Self-hosted Git in Rust with issues, code review, and releases.</p>

Push and pull over SSH or HTTPS. Manage repositories through the [web UI](web/README.md), the [`og` CLI](docs/cli.md), or the [gRPC API](proto/opengit.proto).

## Quick start

For the [stable release (1.14.11)](https://github.com/zhubby/OpenGit/releases/tag/v1.14.11), verify `SHA256SUMS` and add the extracted `bin/` directory to your `PATH`.

To build the `1.18.5` candidate from source, install a Rust 2024 toolchain, a C compiler, `pkg-config`, and `protoc` with proto3 optional support.

```sh
cargo build --locked --release --bins
export PATH="$PWD/target/release:$PATH"
```

Start a local SQLite server in a temporary directory. You’ll need OpenSSL and Git.

```sh
umask 077
cd "$(mktemp -d)"
export OPENGIT_CONFIG_DIR="$PWD/client"
openssl rand -hex 32 > bootstrap
OPENGIT_BOOTSTRAP_FILE="$PWD/bootstrap" opengit &
server_pid=$!
```

Once the server is listening, create and clone your first repository in the same shell. Replace `alice@example.com` with the author email you use in Git. The current source build requires an email for activation, invitations and registration. If you use an older release, follow the instructions bundled with that release.

```sh
export OPENGIT_HOST=127.0.0.1:50051 OPENGIT_PLAINTEXT=1
og auth activate alice --email alice@example.com < bootstrap
og repo create demo --add-readme
og repo clone alice/demo
```

Stop the demo with `kill "$server_pid"`.

**Before allowing remote access**, enable TLS. On new 1.7 instances, also change the [default administrator password](docs/auth.md) for the `opengit` account. Its initial password is `opengit`.

## Documentation

Browse the [Chinese handbook](https://github.com/zhubby/OpenGit/blob/main/docs/SUMMARY.md) or build it from the root of a source checkout with Python 3.9+ and mdBook.

```sh
cargo install mdbook --version 0.5.4 --locked
mdbook build
python3 packaging/check-mdbook.py
```

Open `target/mdbook/index.html` offline or run `mdbook serve` for live preview. Add new chapters to `docs/SUMMARY.md`. Build the handbook before building the Web image or running the full Web integration suite. Instance administrators can open it from **Admin → Handbook** at `/docs`. The handbook includes deployment records and internal addresses. Review them before sharing the generated site.

[Docker Compose and Helm](docs/deploy.md) · [PostgreSQL and upgrades](docs/database.md) · [Backups](docs/operations.md) · [GitHub and GitLab imports](docs/imports.md) · [Go SDK](sdk/go/README.md)
