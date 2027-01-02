#!/usr/bin/env python3
# [INPUT]: 本地导入进程、可选的旧版进程与固定 Git 历史
# [OUTPUT]: 首次预检、Git 引用公告与抓取的耗时、HTTP 响应字节、请求数和完整性对照
# [POS]: 交替运行真实进程，仅通过回环 Smart HTTP 测试 v2 前缀筛选、忽略提示的来源与 v0 回退
# [PROTOCOL]: Update this header on change, then check AGENTS.md
import argparse
import base64
import hashlib
import http.server
import json
import os
import shlex
import shutil
import statistics
import tempfile
import threading
import time
import uuid
from pathlib import Path

from import_support import (
    GitHandler,
    call,
    create_large,
    env,
    expected_snapshot,
    git,
    refs,
    worker,
)

prefixes = ["HEAD", "refs/heads/", "refs/tags/", "refs/notes/"]
token = "local-test-code"
auth = "Basic " + base64.b64encode(f"oauth2:{token}".encode()).decode()


def prepare(root):
    large = root / "large.git"
    create_large(large)
    assert len(refs(large)) == 47
    many = root / "many.git"
    mr = root / "mr.git"
    for dest in (many, mr):
        git(root, "clone", "--bare", "--local", "--quiet", large, dest)
    tip = git(many, "rev-parse", "HEAD").decode().strip()
    updates = [
        f"create refs/{scope}/extra-{i} {tip}\n"
        for scope in ("heads", "tags")
        for i in range(1500)
    ]
    git(many, "update-ref", "--stdin", inp="".join(updates).encode())
    git(many, "pack-refs", "--all")
    # 带附注标签需保留标签对象；专属 MR 提交不应进入本地对象库。
    git(mr, "tag", "-a", "release", "-m", "release", "HEAD~5")
    git(mr, "notes", "add", "-m", "example", "HEAD")
    extra = (
        git(mr, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "mr-only")
        .decode()
        .strip()
    )
    updates = [f"create refs/merge-requests/{i}/head {extra}\n" for i in range(10000)]
    git(mr, "update-ref", "--stdin", inp="".join(updates).encode())
    git(mr, "pack-refs", "--all")
    assert len(refs(many)) == 3047 and len(refs(mr)) == 10049
    return {src.stem: expected_snapshot(src, {}) for src in (large, many, mr)}


def ls_refs(data):
    lines = []
    while data != b"0000":
        n = int(data[:4], 16)
        if n == 1:
            data = data[4:]
            continue
        assert 4 < n <= len(data)
        lines.append(data[4:n].decode().rstrip("\n"))
        data = data[n:]
    assert lines[0] == "command=ls-refs" and "symrefs" in lines
    return [
        line[len("ref-prefix ") :] for line in lines if line.startswith("ref-prefix ")
    ]


def extra_refs(oid):
    # v2 的前缀仅为提示。多返回超过 4 MiB 的无关引用，包含非 UTF-8 名称。
    def packet(name):
        line = oid + b" refs/merge-requests/" + name + b"/head\n"
        return b"%04x" % (len(line) + 4) + line

    return b"".join(packet(str(i).encode()) for i in range(61000)) + packet(b"\xff")


class Handler(GitHandler):
    def do_GET(self):
        assert self.headers.get_all("Authorization") == [auth]
        data = self.request_body()
        v0 = self.server.v0
        headers, body = self.upload_pack(data, v0=v0)
        if self.command == "GET":
            assert (b"version 2\n" in body) != v0
            kind = "info"
        elif b"command=ls-refs" in data:
            kind = "ls-refs"
            if self.server.extra and len(self.server.events) == 1:
                assert body.endswith(b"0000")
                body = body[:-4] + self.server.extra + b"0000"
        else:
            assert b"command=fetch" in data or b"want " in data
            kind = "pack"
        self.server.events.append(
            dict(
                kind=kind,
                bytes=len(body),
                prefixes=ls_refs(data) if kind == "ls-refs" else [],
                mr=body.count(b" refs/merge-requests/") if kind != "pack" else 0,
            )
        )
        self.reply(200, body, headers)

    do_POST = do_GET


def network(events, v0, check_prefixes):
    kinds = [e["kind"] for e in events]
    if v0:
        assert kinds == ["info", "info", "pack"], kinds
        first = events[0]
        assert first["mr"] == 10000
    else:
        assert kinds == ["info", "ls-refs", "info", "ls-refs", "pack"], kinds
        first = events[1]
        if check_prefixes:
            assert (
                sorted(first["prefixes"]) == sorted(prefixes) and first["mr"] == 0
            ), first
            assert events[3]["mr"] == 0
    return dict(
        git_requests=len(events),
        git_bytes=sum(e["bytes"] for e in events),
        listing_bytes=first["bytes"],
        listing_mr=first["mr"],
        prefixes=first["prefixes"],
        pack_response_bytes=events[-1]["bytes"],
    )


def trace_wrapper(work):
    # 独立导入进程会清空环境变量。仅在临时测试目录注入 Trace2，报告不保存原始命令行。
    trace = work / "trace"
    wrapper = work / "git"
    wrapper.write_text(
        "#!/bin/sh\n"
        f"export GIT_TRACE2_EVENT={shlex.quote(str(trace))}\n"
        f'exec {shlex.quote(shutil.which("git"))} "$@"\n'
    )
    wrapper.chmod(0o700)
    return trace


def timings(trace):
    commands = {}
    spans = {}
    for line in trace.read_text().splitlines():
        event = json.loads(line)
        sid = event["sid"]
        if "/" in sid:
            continue
        if event["event"] == "start":
            for name in ("fetch", "ls-remote", "remote-http"):
                if name in event["argv"]:
                    commands[sid] = name
                    break
        if event["event"] == "exit" and sid in commands:
            name = commands[sid]
            assert name not in spans
            spans[name] = event["t_abs"] * 1000
    fetch = spans.pop("fetch")
    assert spans and fetch > 0, spans
    return dict(listing_ms=round(sum(spans.values()), 2), fetch_ms=round(fetch, 2))


def verify(directory, source, expected, data):
    bare = directory / "repo.git"
    assert json.loads((directory / "snapshot.json").read_text()) == [source, expected]
    assert refs(bare) == expected["refs"]
    assert git(bare, "symbolic-ref", "HEAD").strip() == b"refs/heads/trunk"
    for key in ("branch", "digest", "objects", "submodules"):
        assert expected[key] == data[key], key
    for key in ("branches", "tags", "notes"):
        prefix = "refs/heads/" if key == "branches" else f"refs/{key}/"
        assert data[key] == sum(k.startswith(prefix) for k in expected["refs"]), key
    assert int(data["bytes"]) == expected["bytes"] and data["lfs"] == []
    fetched = (bare / "FETCH_HEAD").read_text()
    assert fetched and token not in fetched and auth.split()[1] not in fetched
    assert not git(
        bare,
        "fsck",
        "--strict",
        "--full",
        "--no-progress",
        "--unreachable",
        "--no-reflogs",
    )
    return hashlib.sha256(json.dumps(expected, sort_keys=True).encode()).hexdigest()


def run(server, case, expected, side, binary, iteration, check_prefixes, extra=b""):
    server.v0 = case == "mr-v0"
    server.extra = extra
    server.events = []
    base = f"http://127.0.0.1:{server.server_port}"
    source = base + "/group/" + case.split("-")[0] + ".git"
    job = uuid.uuid4().hex
    with tempfile.TemporaryDirectory(dir="/tmp") as t:
        work = Path(t)
        uds = str(work / "w.sock")
        storage = work / "storage"
        trace = trace_wrapper(work)
        with worker(binary, uds, storage, t + os.pathsep + env["PATH"]):
            start = time.perf_counter_ns()
            result = call(
                uds,
                "preview",
                job,
                source=source,
                instance=base,
                provider="gitlab-self-managed",
                token=token,
            )
            elapsed = (time.perf_counter_ns() - start) / 1e6
            assert result["ok"], result
            stats = network(server.events, server.v0, check_prefixes)
            spans = timings(trace)
            manifest = verify(storage / job, source, expected, result["data"])
            assert call(uds, "cleanup", job)["ok"] and not (storage / job).exists()
    return dict(
        side=side,
        case=case,
        iteration=iteration,
        ms=round(elapsed, 2),
        manifest=manifest,
        objects=expected["objects"],
        refs=len(expected["refs"]),
        **stats,
        **spans,
    )


def summarize(rows):
    result = {}
    for row in rows:
        side, case = row["side"], row["case"]
        samples = [r for r in rows if r["case"] == case and r["side"] == side]
        if case in result.setdefault(side, {}):
            continue
        part = {}
        for key in (
            "ms",
            "listing_ms",
            "fetch_ms",
            "git_requests",
            "git_bytes",
            "listing_bytes",
            "listing_mr",
            "pack_response_bytes",
        ):
            part[key] = statistics.median(r[key] for r in samples)
        for key in ("refs", "objects", "manifest", "prefixes"):
            assert all(r[key] == row[key] for r in samples)
            part[key] = row[key]
        result[side][case] = part
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("binary", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--baseline", type=Path, help="旧版导入进程，按轮次交替运行")
    parser.add_argument(
        "--expect-prefixes",
        action="store_true",
        help="要求候选版 v2 首次公告限定四个前缀",
    )
    parser.add_argument("-n", type=int, default=3, help="各组 v2 测试轮数")
    parser.add_argument("--v0-rounds", type=int, default=1, help="v0 测试轮数")
    args = parser.parse_args()
    binaries = {}
    if args.baseline:
        binaries["baseline"] = args.baseline.resolve()
    binaries["candidate"] = args.binary.resolve()
    if (
        not __debug__
        or min(args.n, args.v0_rounds) < 1
        or not all(b.is_file() for b in binaries.values())
    ):
        parser.error("需要有效的导入进程、正数轮次及开启断言的 Python")
    if args.output.exists():
        parser.error("请指定新的报告路径")
    checksums = {
        side: hashlib.sha256(binary.read_bytes()).hexdigest()
        for side, binary in binaries.items()
    }
    rows = []
    with tempfile.TemporaryDirectory() as repo_root:
        env["GIT_PROJECT_ROOT"] = repo_root
        cases = prepare(Path(repo_root))
        with http.server.HTTPServer(("127.0.0.1", 0), Handler) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                for i in range(args.n + args.v0_rounds):
                    fixtures = cases if i < args.n else {"mr-v0": cases["mr"]}
                    for case, expected in fixtures.items():
                        order = binaries if i % 2 == 0 else reversed(binaries)
                        for side in order:
                            row = run(
                                server,
                                case,
                                expected,
                                side,
                                binaries[side],
                                i + 1 if i < args.n else i - args.n + 1,
                                side == "candidate" and args.expect_prefixes,
                            )
                            rows.append(row)
                            print(json.dumps(row), flush=True)
                # 单独验收忽略前缀的来源，不混入性能中位数。
                large = cases["large"]
                ignored = run(
                    server,
                    "large",
                    large,
                    "candidate",
                    binaries["candidate"],
                    1,
                    False,
                    extra_refs(large["refs"]["refs/heads/trunk"].encode()),
                )
                assert ignored["listing_bytes"] > 4 * 1024 * 1024
                assert ignored["listing_mr"] == 61001
                if args.expect_prefixes:
                    assert sorted(ignored["prefixes"]) == sorted(prefixes)
            finally:
                server.shutdown()
        for side, binary in binaries.items():
            assert (
                checksums[side] == hashlib.sha256(binary.read_bytes()).hexdigest()
            ), side
        report = dict(
            git=git(repo_root, "version").decode().strip(),
            sha256=checksums,
            n=args.n,
            v0_rounds=args.v0_rounds,
            ignored_prefixes=ignored,
            summary=summarize(rows),
            runs=rows,
        )
        with args.output.open("x") as out:
            json.dump(report, out, indent=2)


if __name__ == "__main__":
    main()
