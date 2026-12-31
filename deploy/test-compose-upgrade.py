#!/usr/bin/env python3
# [INPUT]: 两对带历史提交标记的 Core/Web 镜像、候选镜像、PostgreSQL 17、Docker Compose、nginx 与 Git。
# [OUTPUT]: 逐组记录停写点、原生卷摘要、升级与回退后的登录、原会话、实例指纹和 Git HEAD。
# [POS]: 仅使用随机项目和本机回环端口。业务迁移与快照损坏测试由 test-upgrade.py 负责。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
import argparse
import contextlib
import datetime
import hashlib
import http.cookiejar
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import ssl
import subprocess
import tempfile
import time
import urllib.request

HERE = Path(__file__).resolve().parent
REVISIONS = {
    28: "a996bdc6d5ce0ac081c9c643c4f7aaa342c601e2",
    33: "6a714a95d4eb644fbff2d53aaaf2f8af9c02f6e4",
}
POSTGRES = """
services:
  opengit:
    depends_on:
      db:
        condition: service_healthy
  db:
    image: "${TEST_POSTGRES}"
    pull_policy: never
    volumes: ["pg-data:/var/lib/postgresql/data"]
    secrets: [pg-cert, pg-key, pg-password, pg-hba]
    environment:
      POSTGRES_PASSWORD_FILE: /run/secrets/pg-password
    entrypoint: ["sh", "-ec"]
    command:
      - |
        cp /run/secrets/pg-key /tmp/db.key
        chmod 0600 /tmp/db.key
        chown postgres /tmp/db.key
        exec docker-entrypoint.sh postgres -c ssl=on -c ssl_key_file=/tmp/db.key -c ssl_cert_file=/run/secrets/pg-cert -c hba_file=/run/secrets/pg-hba
    healthcheck:
      test: ["CMD", "pg_isready", "-h", "127.0.0.1", "-U", "postgres"]
      interval: 2s
      retries: 30
volumes:
  pg-data:
secrets:
  pg-hba:
    file: "${OPENGIT_SECRETS_DIR}/pg_hba.conf"
  pg-cert:
    file: "${OPENGIT_SECRETS_DIR}/database.crt"
  pg-key:
    file: "${OPENGIT_SECRETS_DIR}/database.key"
  pg-password:
    file: "${OPENGIT_SECRETS_DIR}/password"
"""
# 格式 28 的 Web 只读取 WEB_SESSION_KEY。在容器内读取文件，不将密钥写入 Compose 或报告。
WEB28 = """
services:
  web:
    command: ["sh", "-ec", 'export WEB_SESSION_KEY="$$(cat /run/secrets/web-session-key)" && exec node server.js']
"""


def require(value, message):
    if not value:
        raise RuntimeError(message)


def run(*args, **kwargs):
    return subprocess.run(
        args, stdout=subprocess.PIPE, check=True, timeout=210, **kwargs
    ).stdout


def image(tag, schema=None):
    info = json.loads(run("docker", "image", "inspect", tag))[0]
    labels = info["Config"].get("Labels") or {}
    revision = labels.get("org.opencontainers.image.revision")
    if schema is not None:
        version = "1.18.5" if schema == 35 else "1.14.11"
        require(
            labels.get("org.opencontainers.image.version") == version, "image version"
        )
        require(re.fullmatch("[0-9a-f]{40}", revision or ""), "missing image revision")
        if schema in REVISIONS:
            require(revision == REVISIONS[schema], "unexpected historical revision")
    return dict(
        tag=tag, id=info["Id"], architecture=info["Architecture"], revision=revision
    )


def setup(work, postgres):
    config = work / "config"
    config.mkdir()
    for name in ["compose.yaml", "compose.init.yaml", "compose.postgres.yaml"]:
        shutil.copy2(HERE / name, config / name)
    (config / "web28.yaml").write_text(WEB28)
    run("sh", HERE / "init-local.sh", config / "keys")
    if postgres:
        (config / "db.yaml").write_text(POSTGRES)
        keys = config / "keys"
        password = secrets.token_hex(32)
        (keys / "password").write_text(password + "\n")
        # 短连接可能在取样前结束。限制 TCP 仅接受 TLS，管理查询只走容器内的 Unix socket。
        (keys / "pg_hba.conf").write_text(
            "local all all trust\nhostssl all all all scram-sha-256\n"
        )
        (keys / "database.url").write_text(
            f"postgresql://postgres:{password}@db/postgres?sslmode=require\n"
        )
        # 独立数据库 CA。签发后立即删除不参与恢复的私钥。
        for kind in ["ca", "db"]:
            options = (
                ["-x509", "-days", "1", "-addext", "basicConstraints=critical,CA:TRUE"]
                if kind == "ca"
                else ["-new"]
            )
            run(
                "openssl",
                "req",
                *options,
                "-newkey",
                "ec",
                "-pkeyopt",
                "ec_paramgen_curve:prime256v1",
                "-nodes",
                "-keyout",
                work / "issuer.key" if kind == "ca" else keys / "database.key",
                "-out",
                keys / "database-ca.crt" if kind == "ca" else work / "db.csr",
                "-subj",
                f"/CN={kind}",
            )
        (work / "extensions").write_text(
            "subjectAltName=DNS:db\nextendedKeyUsage=serverAuth\n"
        )
        run(
            "openssl",
            "x509",
            "-req",
            "-in",
            work / "db.csr",
            "-CA",
            keys / "database-ca.crt",
            "-CAkey",
            work / "issuer.key",
            "-set_serial",
            "1",
            "-days",
            "1",
            "-extfile",
            work / "extensions",
            "-out",
            keys / "database.crt",
        )
        (work / "issuer.key").unlink()
        for path in keys.iterdir():
            if path.name != "database.key":
                path.chmod(0o444)
    return config


def settings():
    with contextlib.ExitStack() as stack:
        ports = {}
        for name in ["GRPC", "HTTPS", "SSH", "WEB", "PROXY"]:
            listener = stack.enter_context(socket.socket())
            listener.bind(("127.0.0.1", 0))
            ports[f"OPENGIT_{name}_PORT"] = str(listener.getsockname()[1])
    return {
        **ports,
        "WEB_ORIGIN": "https://127.0.0.1:" + ports["OPENGIT_PROXY_PORT"],
        "WEB_COOKIE_SECURE": "true",
        "OPENGIT_TLS_HOST": "localhost",
        "OPENGIT_BIND": "127.0.0.1",
    }


@contextlib.contextmanager
def proxy(config, env):
    path = config / "nginx.conf"
    path.write_text(f"""
worker_processes 1;
pid nginx.pid;
error_log stderr warn;
events {{ worker_connections 128; }}
http {{
    access_log off;
    client_body_temp_path body;
    proxy_temp_path proxy;
    fastcgi_temp_path fastcgi;
    scgi_temp_path scgi;
    uwsgi_temp_path uwsgi;
    server {{
        listen 127.0.0.1:{env["OPENGIT_PROXY_PORT"]} ssl;
        ssl_certificate keys/tls.crt;
        ssl_certificate_key keys/tls.key;
        location / {{
            proxy_pass http://127.0.0.1:{env["OPENGIT_WEB_PORT"]};
            proxy_set_header Host $http_host;
            proxy_set_header X-Forwarded-Proto https;
        }}
    }}
}}
""")
    with subprocess.Popen(
        ["nginx", "-e", "stderr", "-p", f"{config}/", "-c", path, "-g", "daemon off;"]
    ) as proc:
        try:
            for _ in range(60):
                require(proc.poll() is None, "nginx exited")
                try:
                    with socket.create_connection(
                        ("127.0.0.1", int(env["OPENGIT_PROXY_PORT"])), 1
                    ):
                        break
                except OSError:
                    time.sleep(0.1)
            else:
                raise RuntimeError("nginx unavailable")
            yield
        finally:
            proc.terminate()
            proc.wait(15)


class Browser:
    def __init__(self, config, origin):
        self.origin = origin
        self.jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({}),
            urllib.request.HTTPSHandler(
                context=ssl.create_default_context(cafile=config / "keys/ca.crt")
            ),
            urllib.request.HTTPCookieProcessor(self.jar),
        )

    def request(self, path, body=None):
        headers = {"Origin": self.origin}
        data = None
        if body is not None:
            headers["x-csrf-token"] = self.request("auth/csrf")["token"]
            headers["Content-Type"] = "application/json"
            data = json.dumps(body).encode()
        request = urllib.request.Request(f"{self.origin}/api/{path}", data, headers)
        with self.opener.open(request, timeout=15) as response:
            if response.status == 204:
                return None
            return json.load(response)["data"]

    def login(self, password):
        profile = self.request("auth/login", {"login": "opengit", "password": password})
        require(profile["login"] == "opengit", "password login failed")
        cookie = next(c for c in self.jar if c.name == "__Host-opengit_session")
        require(
            cookie.secure and cookie.has_nonstandard_attr("HttpOnly"), "cookie flags"
        )
        return cookie.value


def config_digest(config):
    digest = hashlib.sha256()
    for path in sorted(config.rglob("*")):
        if path.is_file():
            digest.update(str(path.relative_to(config)).encode())
            digest.update(hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


class Project:
    def __init__(self, config, shared, schema, engine, images):
        self.config = config
        self.name = "og-upgrade-" + secrets.token_hex(10)
        self.postgres = engine == "postgres"
        self.volumes = ["data", "web-data"] + (["pg-data"] if self.postgres else [])
        self.schema = schema
        self.engine = engine
        self.core = images[str(schema)]["core"]["id"]
        self.env = {
            k: v
            for k, v in os.environ.items()
            if not k.startswith(("COMPOSE_", "WEB_", "OPENGIT_"))
        }
        self.env.update(
            shared,
            DOCKER_DEFAULT_PLATFORM="linux/"
            + images[str(schema)]["core"]["architecture"],
            OPENGIT_SECRETS_DIR=str(config / "keys"),
            OPENGIT_IMAGE=self.core,
            OPENGIT_WEB_IMAGE=images[str(schema)]["web"]["id"],
            TEST_POSTGRES=images["postgres"]["id"],
            OPENGIT_COMPATIBLE_VERSION="1.18.5" if schema == 35 else "1.14.11",
        )

    def compose(self, *args, init=False, **options):
        names = ["compose.yaml"]
        if self.postgres:
            names.extend(["compose.postgres.yaml", "db.yaml"])
        if self.schema == 28:
            names.append("web28.yaml")
        if init:
            names.append("compose.init.yaml")
        files = [arg for name in names for arg in ("-f", self.config / name)]
        return run(
            "docker",
            "compose",
            "--env-file",
            "/dev/null",
            "-p",
            self.name,
            *files,
            *args,
            env=self.env,
            **options,
        )

    def og(self, *args, **options):
        return self.compose("exec", "-T", "opengit", "og", *args, **options)

    def audit(self):
        rows = json.loads(self.og("admin", "audit", "--limit", "200", "--json"))
        require(0 < len(rows) < 200, "incomplete audit history")
        return [(row["id"], row["epoch"], row["action"]) for row in rows]

    def start(self, init=False):
        self.compose("up", "--wait", "--wait-timeout", "120", init=init)
        health = json.loads(self.og("health", "--host", "localhost:50051", "--json"))
        require(
            health["ready"]
            and health["database"] == self.engine
            and health["schema_version"] == self.schema
            and health["version"] == self.env["OPENGIT_COMPATIBLE_VERSION"],
            "unexpected health",
        )
        if self.postgres:
            result = self.compose(
                "exec",
                "-T",
                "db",
                "psql",
                "-U",
                "postgres",
                "-Atc",
                "SELECT current_setting('server_version_num')::int/10000=17 "
                "AND current_setting('ssl')='on' AND current_setting('hba_file')='/run/secrets/pg-hba' "
                "AND (SELECT array_agg(type ORDER BY line_number)=ARRAY['local','hostssl'] FROM pg_hba_file_rules)",
            )
            require(result.strip() == b"t", "expected PostgreSQL 17 over TLS")
        return health["instance_fingerprint"]

    def freeze(self):
        self.compose("stop")
        require(
            not self.compose("ps", "-q", "--status", "running").strip(),
            "writers still running",
        )
        if self.postgres:
            self.inspect_volume(
                "pg-data", "test ! -e postmaster.pid && test -s PG_VERSION"
            )

    def inspect_volume(self, name, script, target=None):
        mounts = ["-v", f"{self.name}_{name}:/source:ro"]
        if target:
            mounts.extend(["-v", f"{target.name}_{name}:/copy"])
        return run(
            "docker",
            "run",
            "--rm",
            "--platform",
            self.env["DOCKER_DEFAULT_PLATFORM"],
            "--network",
            "none",
            "--user",
            "0",
            *mounts,
            "--entrypoint",
            "bash",
            self.core,
            "-euo",
            "pipefail",
            "-c",
            "cd /source; " + script,
        )

    def manifest(self):
        entries = {"config": config_digest(self.config)}
        for name in self.volumes:
            entries[name] = (
                self.inspect_volume(
                    name, 'test -n "$(ls -A)"; tar --sort=name -cf - . | sha256sum'
                )
                .decode()
                .split()[0]
            )
        return entries

    def copy_to(self, target):
        target.compose("create")
        for name in self.volumes:
            self.inspect_volume(
                name, 'test -z "$(ls -A /copy)"; cp -a . /copy/', target
            )

    def offline(self):
        if self.postgres:
            self.compose("up", "--wait", "--wait-timeout", "90", "db")
        for action in (
            ["migrate", "migrate", "verify"] if self.schema == 35 else ["verify"]
        ):
            self.compose("run", "--rm", "--no-deps", "-T", "opengit", action)

    def cleanup(self):
        self.compose("down", "--volumes", "--remove-orphans")


def seed(project, work):
    email = ["--email", "alice@example.test"] if project.schema == 33 else []
    project.og(
        "auth",
        "activate",
        "alice",
        *email,
        "--host",
        "localhost:50051",
        input=(project.config / "keys/bootstrap").read_bytes(),
    )
    project.og(
        "auth",
        "token",
        "create",
        "backup-test",
        "--role",
        "5",
        "--ttl",
        "1800",
        "-o",
        "/tmp/git-token",
    )
    (work / "token").write_bytes(
        project.compose("exec", "-T", "opengit", "cat", "/tmp/git-token")
    )
    (work / "askpass").write_text('#!/bin/sh\ncat "$GIT_TEST_TOKEN"\n')
    (work / "askpass").chmod(0o700)
    project.og("repo", "create", "demo", "--add-readme")


def git_head(project, work, name):
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env.update(
        GIT_CONFIG_GLOBAL="/dev/null",
        GIT_CONFIG_NOSYSTEM="1",
        GIT_TERMINAL_PROMPT="0",
        GIT_SSL_CAINFO=str(project.config / "keys/ca.crt"),
        GIT_ASKPASS=str(work / "askpass"),
        GIT_TEST_TOKEN=str(work / "token"),
    )
    port = project.env["OPENGIT_HTTPS_PORT"]
    run(
        "git",
        "-c",
        "credential.helper=",
        "-c",
        "http.proxy=",
        "clone",
        "-q",
        f"https://alice@127.0.0.1:{port}/alice/demo.git",
        work / name,
        env=env,
    )
    return run("git", "-C", work / name, "rev-parse", "HEAD", env=env).decode().strip()


def exercise(work, schema, engine, images):
    shared = settings()
    origin = shared["WEB_ORIGIN"]
    config = setup(work, engine == "postgres")
    (config / "environment.json").write_text(json.dumps(shared, sort_keys=True))
    source = Project(config, shared, schema, engine, images)
    result = {"schema": schema, "engine": engine}
    with contextlib.ExitStack() as stack:
        stack.callback(source.cleanup)
        fingerprint = source.start(init=True)
        seed(source, work)
        result["head"] = git_head(source, work, "initial")
        password = secrets.token_urlsafe(32)
        browser = Browser(config, origin)
        with proxy(config, shared):
            browser.login("opengit")
            browser.request(
                "auth/password", {"currentPassword": "opengit", "password": password}
            )
            original = browser.login(password)
            require(
                browser.request("session")["login"] == "opengit", "original session"
            )
        events = source.audit()
        event_id, epoch, action = events[-1]
        require(epoch and action == "password.login", "missing confirmed login event")
        result.update(last_event_id=event_id, last_action=action, epoch=epoch)
        source.freeze()
        (config / "keys/bootstrap").unlink()
        result["stopped_at"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
        result["snapshot"] = source.manifest()
        for stage, version in [("upgrade", 35), ("rollback", schema)]:
            print(schema, engine, stage, flush=True)
            started = time.monotonic()
            copy = shutil.copytree(config, work / stage)
            restored = json.loads((copy / "environment.json").read_text())
            target = Project(copy, restored, version, engine, images)
            stack.callback(target.cleanup)
            source.copy_to(target)
            require(target.manifest() == result["snapshot"], "incomplete native clone")
            target.offline()
            require(target.start() == fingerprint and fingerprint, "instance changed")
            target.og(
                "auth",
                "login",
                "--host",
                "localhost:50051",
                "--with-token",
                input=(work / "token").read_bytes(),
            )
            require(target.audit()[: len(events)] == events, "audit history changed")
            with proxy(copy, restored):
                require(
                    browser.request("session")["login"] == "opengit", "old session lost"
                )
                require(any(c.value == original for c in browser.jar), "cookie changed")
                Browser(copy, origin).login(password)
            require(
                git_head(target, work, stage + "-repo") == result["head"],
                "Git HEAD changed",
            )
            result[stage] = dict(
                schema=version,
                seconds=round(time.monotonic() - started, 3),
                original_session=True,
                password_login=True,
                git_clone=True,
                fingerprint_match=True,
                preserved_events=len(events),
            )
            target.freeze()
        require(
            source.manifest() == result["snapshot"], "original volumes were modified"
        )
    result.update(cleanup=True, status="passed")
    return result


def main():
    parser = argparse.ArgumentParser(
        description="验证旧版 Compose 停写、升级和独立副本回滚"
    )
    for schema in [28, 33, 35]:
        for service in ["core", "web"]:
            parser.add_argument(f"--{service}{schema}", required=True)
    parser.add_argument("--postgres", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    require(not args.output.exists(), "refusing to overwrite a report")
    endpoint = (
        os.environ.get("DOCKER_HOST")
        or run(
            "docker",
            "context",
            "inspect",
            "--format",
            '{{(index .Endpoints "docker").Host}}',
        )
        .decode()
        .strip()
    )
    require(endpoint.startswith("unix:///"), "local Docker socket required")
    os.umask(0o077)
    images = {"postgres": image(args.postgres)}
    for schema in [28, 33, 35]:
        pair = {
            service: image(getattr(args, f"{service}{schema}"), schema)
            for service in ["core", "web"]
        }
        require(pair["core"]["revision"] == pair["web"]["revision"], "mixed revisions")
        require(
            pair["core"]["architecture"]
            == pair["web"]["architecture"]
            == images["postgres"]["architecture"],
            "mixed architectures",
        )
        images[str(schema)] = pair
    report = {"images": images, "cases": [], "status": "running"}
    for schema in [33, 28]:
        for engine in ["postgres", "sqlite"]:
            with tempfile.TemporaryDirectory(
                dir="/tmp", prefix="og-compose-upgrade-"
            ) as folder:
                case = exercise(Path(folder), schema, engine, images)
            report["cases"].append(case)
            args.output.write_text(json.dumps(report, indent=2) + "\n")
    report["status"] = "passed"
    args.output.write_text(json.dumps(report, indent=2) + "\n")


if __name__ == "__main__":
    main()
