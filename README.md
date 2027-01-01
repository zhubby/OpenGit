<!--
[INPUT]: OpenGit 服务、og 客户端、Git 适配器和品牌标志。
[OUTPUT]: 英文项目简介、1.18.6 下载与升级、源码构建、本机启动、首次激活、账号邮箱、登录用户文档入口与 mdBook 构建步骤。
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

Download the [OpenGit 1.18.6 release](https://github.com/zhubby/OpenGit/releases/tag/v1.18.6) for your platform. Verify `SHA256SUMS` and add the extracted `bin/` directory to your `PATH`.

Upgrading an existing instance? Follow the [upgrade and rollback guide](docs/deploy.md#1186-升级与回退) before starting the new server. Format 36 removes previous repository delegation mappings and credentials. Integrations that used them must switch to the [site API](docs/auth.md#codehub-站点用户映射).

To build from source, install a Rust 2024 toolchain, a C compiler, `pkg-config`, and `protoc` with proto3 optional support.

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

Once the server is listening, create and clone your first repository in the same shell. Replace `alice@example.com` with the author email you use in Git. OpenGit 1.18.6 requires an email for activation, invitations and registration. If you use an older release, follow the instructions bundled with that release.

```sh
export OPENGIT_HOST=127.0.0.1:50051 OPENGIT_PLAINTEXT=1
og auth activate alice --email alice@example.com < bootstrap
og repo create demo --add-readme
og repo clone alice/demo
```

Stop the demo with `kill "$server_pid"`.

**Before allowing remote access**, enable TLS and change the [default administrator password](docs/auth.md#初始管理员) for the `opengit` account. Its initial password is `opengit`.

## Documentation

The offline package includes [deployment](docs/deploy.md), [database](docs/database.md), and [operations](docs/operations.md) guides. Browse the [full Chinese handbook](https://github.com/zhubby/OpenGit/blob/v1.18.6/docs/SUMMARY.md) or build it from the root of a source checkout with Python 3.9+ and mdBook.

```sh
cargo install mdbook --version 0.5.4 --locked
mdbook build
python3 packaging/check-mdbook.py
```

Open `target/mdbook/index.html` offline or run `mdbook serve` for live preview. Add new chapters to `docs/SUMMARY.md`. Build the handbook before building the Web image or running the full Web integration suite. Signed-in users can open `/docs` from **Documentation** in the account menu, just below **Personal settings**. The handbook includes deployment records and internal addresses. Review them before sharing the generated site.

[Docker Compose and Helm](docs/deploy.md) · [PostgreSQL and upgrades](docs/database.md) · [Backups](docs/operations.md) · [GitHub and GitLab imports](docs/imports.md) · [Go SDK](sdk/go/README.md)
