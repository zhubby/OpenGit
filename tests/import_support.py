# [INPUT]: 本地 Git 和 Node.js、独立导入进程及临时目录
# [OUTPUT]: 固定历史的裸仓、回环 Smart HTTP 响应、独立统计和 Unix 套接字请求
# [POS]: Git 来源抓取和预检重试测试共用的回环环境，不访问常驻实例
# [PROTOCOL]: Update this header on change, then check AGENTS.md
import gzip
import hashlib
import http.server
import json
import os
import socket
import subprocess as sp
import time
from contextlib import contextmanager
from pathlib import Path

env = dict(
    PATH=os.environ["PATH"],
    GIT_CONFIG_NOSYSTEM="1",
    GIT_CONFIG_GLOBAL="/dev/null",
    GIT_HTTP_EXPORT_ALL="1",
)
for who in ("AUTHOR", "COMMITTER"):
    env["GIT_" + who + "_NAME"] = "Local import tester"
    env["GIT_" + who + "_EMAIL"] = "test@example.invalid"
    env["GIT_" + who + "_DATE"] = "2026-01-01T00:00:00Z"


class GitHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status, data, headers):
        self.send_response(status)
        for k, v in headers:
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def request_body(self):
        data = self.rfile.read(int(self.headers.get("content-length", "0")))
        if self.headers.get("Content-Encoding") == "gzip":
            return gzip.decompress(data)
        return data

    def upload_pack(self, data, *, v0=False):
        path, _, query = self.path.partition("?")
        assert path.startswith("/group/") and path.endswith(
            ("/info/refs", "/git-upload-pack")
        )
        out = sp.check_output(
            ["git", "http-backend"],
            input=data,
            timeout=120,
            env={
                **env,
                "REQUEST_METHOD": self.command,
                "QUERY_STRING": query,
                "CONTENT_LENGTH": str(len(data)),
                "CONTENT_TYPE": self.headers.get("content-type", ""),
                "HTTP_GIT_PROTOCOL": "" if v0 else self.headers.get("git-protocol", ""),
                "PATH_INFO": path[len("/group") :],
            },
        )
        hdr, body = out.split(b"\r\n\r\n", 1)
        return [line.split(": ", 1) for line in hdr.decode().splitlines()], body


def git(d, *args, inp=None):
    return sp.check_output(["git", "-C", d, *args], input=inp, env=env, timeout=120)


def create_large(src):
    raw = src.parent / "fixture"
    sp.run(
        [
            "node",
            "--input-type=module",
            "-e",
            'import {createLargeRepository} from "./web/scripts/integration-import-performance.mjs"; await createLargeRepository(process.argv[1], process.env);',
            str(raw),
        ],
        env=env,
        cwd=Path(__file__).resolve().parents[1],
        check=True,
        timeout=150,
    )
    sp.run(
        ["git", "clone", "--bare", "--quiet", "--no-local", str(raw), src],
        env=env,
        check=True,
        timeout=120,
    )
    assert git(src, "symbolic-ref", "HEAD").strip() == b"refs/heads/trunk"


def refs(d):
    return dict(
        line.split()
        for line in git(d, "for-each-ref", "--format=%(refname) %(objectname)")
        .decode()
        .splitlines()
    )


def expected_snapshot(src, lfs):
    current = {
        k: v
        for k, v in refs(src).items()
        if k.startswith(("refs/heads/", "refs/tags/", "refs/notes/"))
    }
    # 按作用域独立统计，排除只由 GitLab 合并请求引用的历史。
    revisions = "".join(f"{v}\n" for v in sorted(set(current.values()))).encode()
    ids = git(
        src, "rev-list", "--objects", "--stdin", "--no-object-names", inp=revisions
    )
    sizes = list(
        map(
            int,
            git(src, "cat-file", "--batch-check=%(objectsize)", inp=ids).splitlines(),
        )
    )
    digest = hashlib.sha256(
        "".join(f"{k}\t{v}\n" for k, v in sorted(current.items())).encode()
    ).hexdigest()
    return dict(
        branch="trunk",
        refs=current,
        digest=digest,
        objects=len(sizes),
        bytes=sum(sizes),
        submodules=0,
        lfs=lfs,
    )


def call(uds, action, job, **extra):
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(180)
        sock.connect(uds)
        sock.sendall(json.dumps(dict(action=action, id=job, **extra)).encode() + b"\n")
        return json.loads(sock.makefile().readline())


@contextmanager
def worker(binary, uds, storage, path=env["PATH"]):
    process = sp.Popen(
        [binary],
        env=dict(
            PATH=path,
            WEB_IMPORT_SOCKET=uds,
            WEB_IMPORT_DIR=str(storage),
            WEB_IMPORT_LFS_ORIGIN="https://local.invalid",
        ),
    )
    try:
        for _ in range(1000):
            if Path(uds).exists():
                break
            assert process.poll() is None
            time.sleep(0.01)
        else:
            raise TimeoutError("导入进程未创建套接字")
        yield
    finally:
        process.terminate()
        process.wait(timeout=10)
