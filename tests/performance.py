#!/usr/bin/env python3
# [INPUT]: 指定目录中的 release 二进制、本地 Git、临时目录与可选 PostgreSQL 工具
# [OUTPUT]: 限频模式、校验响应的逐次耗时、查询计划、资源采样及锁等待探针
# [POS]: 只访问临时数据库和回环服务，不继承现有部署配置
# [PROTOCOL]: Update this header on change, then check AGENTS.md
import argparse
import contextlib
import hashlib
import io
import json
import platform
import tarfile
import math
import os
from pathlib import Path
import secrets
import select
import sqlite3
import subprocess
import sys
import tempfile
import time

import grpc
import psutil

ROOT = Path(__file__).resolve().parents[1]


def run(*args, **kwargs):
    return subprocess.check_output(args, text=True, timeout=60, **kwargs).strip()


def bindings(work):
    proto = ROOT / "proto"
    run(
        sys.executable,
        "-m",
        "grpc_tools.protoc",
        "-I",
        proto,
        "--python_out=" + str(work),
        "--grpc_python_out=" + str(work),
        *sorted(proto.glob("*.proto")),
    )
    sys.path.insert(0, str(work))
    import opengit_pb2_grpc
    from google.protobuf import symbol_database

    db = symbol_database.Default()
    return opengit_pb2_grpc.OpenGitStub, lambda kind, **kw: db.GetSymbol(
        "opengit.v1." + kind
    )(**kw)


@contextlib.contextmanager
def database(work, engine):
    if engine == "sqlite":

        def sql(query):
            with contextlib.closing(
                sqlite3.connect((work / "data/meta.db").as_uri() + "?mode=ro", uri=True)
            ) as db:
                return [str(row[-1]) for row in db.execute(query)]

        yield {}, sql
        return
    pg = work / "pg"
    env = {k: v for k, v in os.environ.items() if not k.startswith("PG")}
    env["PGHOST"] = str(work)
    run(
        "initdb",
        "-D",
        pg,
        "--locale=C",
        "-E",
        "UTF8",
        "--auth-local=trust",
        "--auth-host=reject",
        env=env,
    )
    run(
        "pg_ctl",
        "-D",
        pg,
        "-l",
        work / "pg.log",
        "-o",
        f"-k {work} -c listen_addresses=''",
        "-w",
        "start",
        env=env,
    )
    try:
        run("createdb", "bench", env=env)

        def sql(query):
            return run(
                "psql",
                "-XAt",
                "-v",
                "ON_ERROR_STOP=1",
                "-d",
                "bench",
                "-c",
                query,
                env=env,
            ).splitlines()

        yield {"OPENGIT_DATABASE_URL": f"host={work} dbname=bench sslmode=disable"}, sql
    finally:
        run("pg_ctl", "-D", pg, "-m", "fast", "-w", "stop", env=env)


def require(ok, what):
    if not ok:
        raise RuntimeError(what)


@contextlib.contextmanager
def server(work, binary, engine, config, stub, *, default_rate=False):
    secret = secrets.token_hex(32)
    env = dict(
        PATH="",
        OPENGIT_BOOTSTRAP=secret,
        OPENGIT_DATA=str(work / "data"),
        OPENGIT_LISTEN="127.0.0.1:0",
        OPENGIT_DATABASE=engine,
        OPENGIT_VERIFY_INTERVAL_SECONDS="0",
        OPENGIT_GC_INTERVAL_SECONDS="0",
        **config,
    )
    if not default_rate:
        env["OPENGIT_RATE_PER_MINUTE"] = "0"
    with subprocess.Popen(
        [binary / "opengit"], env=env, stdout=subprocess.PIPE, text=True
    ) as child:
        try:
            require(select.select([child.stdout], [], [], 30)[0], "startup timeout")
            line = child.stdout.readline().split()
            require(len(line) >= 2 and line[1].startswith("127.0.0.1:"), "startup")
            host = line[1]
            with grpc.insecure_channel(host) as channel:
                yield stub(channel), host, secret, psutil.Process(child.pid)
        finally:
            child.kill()


def stats(values):
    ordered = sorted(values)
    return dict(
        n=len(values),
        **{
            f"p{p}": ordered[math.ceil(p * len(values) / 100) - 1] for p in (50, 95, 99)
        },
        max=max(values),
        over_200ms=sum(x > 200000 for x in values),
    )


def lock_probe(work, engine, call, msg, repo):
    from concurrent.futures import ThreadPoolExecutor

    with ThreadPoolExecutor(max_workers=1) as executor, contextlib.ExitStack() as stack:
        if engine == "sqlite":
            db = stack.enter_context(
                contextlib.closing(sqlite3.connect(work / "data/meta.db"))
            )
            db.execute("BEGIN IMMEDIATE")
            release = db.rollback
        else:
            env = {k: v for k, v in os.environ.items() if not k.startswith("PG")}
            env["PGHOST"] = str(work)
            pg = stack.enter_context(
                subprocess.Popen(
                    ["psql", "-XAtq", "-v", "ON_ERROR_STOP=1", "-d", "bench"],
                    env=env,
                    text=True,
                    stdout=subprocess.PIPE,
                    stdin=subprocess.PIPE,
                )
            )
            stack.callback(pg.terminate)
            pg.stdin.write(
                "BEGIN; SELECT pg_advisory_xact_lock(1330071892); SELECT 1;\n"
            )
            pg.stdin.flush()
            require(
                pg.stdout.readline().strip() == ""
                and pg.stdout.readline().strip() == "1",
                "writer lock",
            )

            def release():
                pg.stdin.write("ROLLBACK;\n")
                pg.stdin.close()
                require(pg.wait(timeout=5) == 0, "release lock")

        t = time.perf_counter_ns()
        writer = executor.submit(
            call, "CreateIssue", msg("NewItem", repo=repo, title="waiting")
        )
        time.sleep(0.1)
        r = time.perf_counter_ns()
        require(
            call("GetItem", msg("ItemKey", repo=repo, number=1)).title == "Issue 0",
            "read",
        )
        read_us = (time.perf_counter_ns() - r) // 1000
        require(not writer.done(), "write must wait")
        release()
        require(writer.result().number == 61, "write after lock")
        return dict(
            hold_ms=100, read_us=read_us, write_us=(time.perf_counter_ns() - t) // 1000
        )


def measure(work, binary, engine, service, sql, msg, samples, git_rounds):
    stub, host, secret, process = service
    alice = stub.Activate(
        msg("Signup", login="alice", email="alice@example.com", secret=secret),
        timeout=10,
    ).token

    def call(name, request, token=alice):
        return getattr(stub, name)(
            request, timeout=15, metadata=(("authorization", "Bearer " + token),)
        )

    def git(*args):
        env = dict(
            PATH=str(binary) + os.pathsep + os.environ["PATH"],
            GIT_CONFIG_NOSYSTEM="1",
            GIT_CONFIG_GLOBAL="/dev/null",
            GIT_TERMINAL_PROMPT="0",
            OPENGIT_HOST=host,
            OPENGIT_TOKEN=alice,
            OPENGIT_PLAINTEXT="1",
        )
        return run(
            "git",
            "-c",
            "user.name=Alice",
            "-c",
            "user.email=alice@example.com",
            *args,
            cwd=work,
            env=env,
        )

    data = {}
    resources = []

    def sample(phase):
        cpu = process.cpu_times()
        if engine == "postgres":
            connections = int(
                sql(
                    "SELECT count(*) FROM pg_stat_activity WHERE datname="
                    "current_database() AND pid<>pg_backend_pid()"
                )[0]
            )
            database_size = int(sql("SELECT pg_database_size(current_database())")[0])
        else:
            connections = sum(
                Path(f.path).name == "meta.db" for f in process.open_files()
            )
            database_size = sum(
                p.stat().st_size for p in (work / "data").glob("meta.db*")
            )
        resources.append(
            dict(
                phase=phase,
                rss=process.memory_info().rss,
                fds=process.num_fds(),
                connections=connections,
                database_bytes=database_size,
                cpu=cpu.system + cpu.user,
                disk_kib=int(run("du", "-sk", work / "data").split()[0]),
                queue=int(
                    sql(
                        "SELECT count(*) FROM platform_tasks WHERE "
                        "state IN ('queued','running')"
                    )[0]
                ),
            )
        )

    def timed(label, action, count=True):
        t = time.perf_counter_ns()
        result = action()
        if count:
            data.setdefault(label, []).append((time.perf_counter_ns() - t) // 1000)
        return result

    invite = call("Invite", msg("Login", login="bob"))
    bob = stub.AcceptInvite(
        msg("Signup", login=invite.id, email="bob@example.com", secret=invite.token),
        timeout=10,
    ).token
    repo = call("CreateRepository", msg("NewRepo", name="demo")).id
    call("SetCollaborator", msg("Grant", repo=repo, login="bob", role=2))
    call("SetPreference", msg("Preference", repo=repo, watch=True), bob)
    sample("empty")
    # 一个目录含 100 个文件，50 次增量提交，每次只改动一个文件。
    content = b"let value = 42;\n" * 99 + b"baseline_marker\n"
    git("init", "-q", "-b", "main", "src")
    src = work / "src"
    for i in range(100):
        (src / f"file{i:03}.rs").write_bytes(
            content if i == 0 else b"let a = 1;\n" * 100
        )
    git("-C", "src", "add", ".")
    git("-C", "src", "commit", "-qm", "seed")
    for i in range(1, 51):
        (src / f"file{i:03}.rs").write_text(f"// revision {i}\n")
        git("-C", "src", "commit", "-qam", f"change {i}")
    url = f"opengit://{host}/alice/demo"
    git("-C", "src", "push", "-q", url, "main")
    oid = git("-C", "src", "rev-parse", "HEAD")
    for i in range(60):
        item = call(
            "CreateIssue",
            msg("NewItem", repo=repo, title=f"Issue {i}", body="a" * 1024),
        )
        require(item.number == i + 1, "issue sequence")
        call("Comment", msg("Discussion", repo=repo, number=1, body=f"comment {i}"))
    for _ in range(300):
        idx = call("GetSearchIndexStatus", msg("SearchIndexQuery", repo=repo)).indexes[
            0
        ]
        if idx.revision == oid and idx.state == "ready" and idx.symbols_ready:
            break
        time.sleep(0.1)
    else:
        raise RuntimeError("index not ready")
    sample("seeded")
    # 只在临时数据库中解释固定查询，避免 EXPLAIN 干扰耗时样本。
    require(len(repo) == 32 and all(c in "0123456789abcdef" for c in repo), "repo id")
    explain = (
        "EXPLAIN QUERY PLAN " if engine == "sqlite" else "EXPLAIN (ANALYZE, BUFFERS) "
    )
    plans = {
        key: sql(explain + query)
        for key, query in {
            "old_lookup": f"SELECT body,rowid FROM repos WHERE id='{repo}' OR owner||'/'||name='{repo}'",
            "lookup": f"SELECT body,rowid FROM repos WHERE id='{repo}'",
            "comments": f"SELECT id,body FROM comments WHERE repo='{repo}' AND number=1 AND id>0 ORDER BY id LIMIT 51",
            "events": f"SELECT * FROM events WHERE repo='{repo}' AND id>0 ORDER BY id LIMIT 50",
            "inbox": "SELECT e.*,i.seen FROM inbox i JOIN events e ON i.event=e.id WHERE i.login='bob' AND i.event>0 ORDER BY i.event LIMIT 50",
        }.items()
    }
    # 把有意制造的锁等待与正常业务耗时分开。读探针必须能在写锁释放前完成。
    lock = lock_probe(work, engine, call, msg, repo)

    checks = [
        (
            "GetItem",
            msg("ItemKey", repo=repo, number=1),
            lambda r: r.title == "Issue 0",
        ),
        (
            "ListItems",
            msg("Filter", repo=repo, limit=50),
            lambda r: [i.number for i in r.items] == list(range(1, 51)),
        ),
        (
            "ListCommentPage",
            msg("DiscussionQuery", repo=repo, number=1, limit=50),
            lambda r: r.more
            and [i.body for i in r.comments] == [f"comment {i}" for i in range(50)],
        ),
        (
            "ListNotifications",
            msg("Inbox", limit=50),
            lambda r: len({n.event.id for n in r.notifications if n.event.repo == repo})
            == 50,
        ),
        (
            "SearchResources",
            msg(
                "SearchResourcesRequest",
                repos=[repo],
                query="baseline_marker",
                kinds=["code"],
            ),
            lambda r: not (r.index_lag or r.partial or r.truncated)
            and len(r.results) == 1
            and r.results[0].path == "file000.rs"
            and r.results[0].number == 100,
        ),
    ]
    for i in range(samples + 2):
        for name, query, check in checks:
            token = bob if name == "ListNotifications" else alice
            result = timed(name, lambda: call(name, query, token), i >= 2)
            require(check(result), name)
        for action in ("tree", "log", "file"):
            query = msg(
                "CodeQuery",
                repo=repo,
                revision="main",
                action=action,
                path="file000.rs" if action == "file" else "",
                limit=100,
            )
            result = timed(action, lambda: call("ReadCode", query), i >= 2)
            require(result.oid == oid and not result.truncated, action)
            require(
                {
                    "tree": b"file099.rs" in result.data,
                    "log": b"change 50" in result.data,
                    "file": result.data == content,
                }[action],
                action,
            )
        query = msg("RawFileQuery", repo=repo, revision="main", path="file000.rs")
        raw = timed(
            "raw",
            lambda: b"".join(chunk.data for chunk in call("ReadRaw", query)),
            i >= 2,
        )
        require(raw == content, "raw bytes")
        query = msg("CodeQuery", repo=repo, revision="main", format="tar")
        archive = timed(
            "archive",
            lambda: b"".join(chunk.data for chunk in call("Archive", query)),
            i >= 2,
        )
        with tarfile.open(fileobj=io.BytesIO(archive), mode="r:") as tar:
            require(
                len(tar.getmembers()) == 100
                and tar.extractfile("file000.rs").read() == content,
                "archive contents",
            )
        if i in (2, samples // 2, samples + 1):
            sample(f"read-{i}")
    body = bytes(range(256)) * 1024
    for i in range(samples):
        chunks = [
            msg(
                "IssueAttachmentChunk",
                meta=msg(
                    "IssueAttachmentUpload", repo=repo, name=f"blob{i}", size=len(body)
                ),
            )
        ]
        chunks.extend(
            msg("IssueAttachmentChunk", data=body[n : n + 65536])
            for n in range(0, len(body), 65536)
        )
        asset = timed("upload", lambda: call("UploadIssueAttachment", iter(chunks)))
        require(asset.sha256 == hashlib.sha256(body).hexdigest(), "upload checksum")
        call(
            "BindIssueAttachments",
            msg("IssueAttachmentBinding", repo=repo, number=i % 60 + 1, ids=[asset.id]),
        )
        key = msg("IssueAttachmentKey", repo=repo, id=asset.id)
        received = timed(
            "download",
            lambda: b"".join(
                frame.data for frame in call("DownloadIssueAttachment", key)
            ),
        )
        require(received == body, "download bytes")
    sample("attachments")
    for i in range(git_rounds):
        dest = f"clone{i}"
        timed("clone", lambda: git("clone", "-q", url, dest))
        require(git("-C", dest, "rev-parse", "HEAD") == oid, "clone")
        (src / "file050.rs").write_text(f"// push {i}\n")
        git("-C", "src", "commit", "-qam", f"push {i}")
        oid = git("-C", "src", "rev-parse", "HEAD")
        timed("push", lambda: git("-C", "src", "push", "-q", url, "main"))
        timed("fetch", lambda: git("-C", dest, "fetch", "-q"))
        require(git("-C", dest, "rev-parse", "origin/main") == oid, "push/fetch")
    for _ in range(200):
        monitor = call("GetMonitoring", msg("Empty"))
        if monitor.active_streams == 0 and not int(
            sql(
                "SELECT count(*) FROM platform_tasks WHERE state IN ('queued','running')"
            )[0]
        ):
            break
        time.sleep(0.05)
    else:
        raise RuntimeError("active streams or queued tasks after drain")
    sample("final")
    return dict(
        engine=engine,
        errors=0,
        timings_us={k: stats(v) for k, v in data.items()},
        samples_us=data,
        resources=resources,
        plans=plans,
        contention=lock,
        system=[platform.system(), platform.machine(), run("git", "--version")],
        run_id=secrets.token_hex(12),
    )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--bin", type=Path, default=ROOT / "target/release")
    parser.add_argument("--engine", choices=("sqlite", "postgres"), default="sqlite")
    parser.add_argument("--samples", type=int, default=30)
    parser.add_argument("--git-rounds", type=int, default=5)
    parser.add_argument(
        "--default-rate", action="store_true", help="保留服务端默认限频"
    )
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    require(min(args.samples, args.git_rounds) > 0, "positive sample counts required")
    binary = args.bin.resolve()
    for name in ("opengit", "git-remote-opengit"):
        require(os.access(binary / name, os.X_OK), f"missing executable {name}")
    with tempfile.TemporaryDirectory(prefix="ogperf-", dir="/tmp") as path:
        work = Path(path)
        stub, msg = bindings(work)
        with database(work, args.engine) as (config, sql):
            with server(
                work, binary, args.engine, config, stub, default_rate=args.default_rate
            ) as service:
                result = measure(
                    work,
                    binary,
                    args.engine,
                    service,
                    sql,
                    msg,
                    args.samples,
                    args.git_rounds,
                )
        result["rate_limit"] = "default" if args.default_rate else "disabled"
        result["binary"] = hashlib.sha256((binary / "opengit").read_bytes()).hexdigest()
        args.output.write_text(json.dumps(result, indent=2) + "\n")
        print(args.engine, {k: v["p50"] for k, v in result["timings_us"].items()})


if __name__ == "__main__":
    main()
