#!/usr/bin/env python3
# [INPUT]: 本地 release 导入进程、Web 大仓样本生成器和可选的基准报告
# [OUTPUT]: 首次预检与失败重试的耗时、Git 响应字节、LFS 并发峰值、引用及完整性对照
# [POS]: 仅使用回环 Git HTTP 和临时裸仓，验证 LFS 下载、失败清理、取消与抓取期间的引用变化
# [PROTOCOL]: Update this header on change, then check AGENTS.md
import argparse
import base64
import gzip
import hashlib
import http.server
import json
import os
import socket
import statistics
import subprocess as sp
import tempfile
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument("binary", type=Path)
parser.add_argument("output", type=Path)
parser.add_argument(
    "--expect-incremental", action="store_true", help="要求重试时仅传输增量数据"
)
parser.add_argument("-n", type=int, default=3)
cases = ["unchanged", "advance", "delete", "race"]
parser.add_argument("--baseline", type=Path)
parser.add_argument(
    "--first-lfs", action="store_true", help="测试首次预检的多批 LFS 下载"
)
parser.add_argument("--expect-peak", type=int, help="要求首次预检的下载峰值等于给定值")
args = parser.parse_args()
binary = args.binary.resolve()
if not __debug__ or not binary.is_file() or args.n < 1:
    parser.error("需要有效的导入进程、正数轮次及开启断言的 Python")
if args.first_lfs and args.expect_incremental:
    parser.error("首次预检不使用重试增量断言")
if args.expect_peak is not None and (not args.first_lfs or args.expect_peak < 1):
    parser.error("--expect-peak 需要 --first-lfs 及正整数")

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
content = b"OpenGit retry test LFS object\n" * 256
oid = hashlib.sha256(content).hexdigest()
lfs = {"oid": oid, "size": len(content)}
pointer = f"version https://git-lfs.github.com/spec/v1\noid sha256:{oid}\nsize {len(content)}\n".encode()
project = "/group/large.git"
lfs_path = project + "/info/lfs/objects/"


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status, data, headers):
        self.send_response(status)
        for k, v in headers:
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        path, _, query = self.path.partition("?")
        data = self.rfile.read(int(self.headers.get("content-length", "0")))
        if self.headers.get("Content-Encoding") == "gzip":
            data = gzip.decompress(data)
        if args.first_lfs and path.startswith((lfs_path, "/signed/")):
            current = trial
            try:
                return current.serve(self, path, data)
            except Exception as exc:
                # 下载故障本身也会返回 LFS_DOWNLOAD，必须单独收集服务端断言失败。
                current.error = exc
                raise
        if path == lfs_path + "batch":
            req = json.loads(data)
            assert req["operation"] == "download" and req["objects"] == [lfs]
            events["batch"] += 1
            if failing:
                return self.reply(503, b"Local temporary LFS failure", [])
            response = {
                "transfer": "basic",
                "objects": [
                    {**lfs, "actions": {"download": {"href": base + lfs_path + oid}}}
                ],
            }
            return self.reply(
                200,
                json.dumps(response).encode(),
                [("Content-Type", "application/vnd.git-lfs+json")],
            )
        if path == lfs_path + oid:
            events["download"] += 1
            return self.reply(
                200, content, [("Content-Type", "application/octet-stream")]
            )
        assert path in (project + "/info/refs", project + "/git-upload-pack")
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
                "HTTP_GIT_PROTOCOL": self.headers.get("git-protocol", ""),
                "PATH_INFO": path[len("/group") :],
            },
        )
        hdr, body = out.split(b"\r\n\r\n", 1)
        events["git_bytes"] += len(body)
        events["git_requests"] += 1
        # 第一次公告已生成，先推进来源 HEAD，确保下一次 fetch 读到不同的引用。
        if (
            change_during_fetch
            and events["git_requests"] == 1
            and b"version 2\n" not in body
        ):
            reset("race")
        if change_during_fetch and b"command=ls-refs" in data:
            reset("race")
        if b"command=fetch" in data or b"want " in data:
            events["pack_response_bytes"] += len(body)
        self.reply(
            200, body, [line.split(": ", 1) for line in hdr.decode().splitlines()]
        )

    do_POST = do_GET


def git(*args, inp=None, d=None):
    return sp.check_output(
        ["git", "-C", d or src, *args], input=inp, env=env, timeout=120
    )


def commit(base, name, blob):
    raw = git("ls-tree", base)
    new = git("hash-object", "-w", "--stdin", inp=blob).strip()
    tree = (
        git("mktree", inp=raw + b"100644 blob " + new + b"\t" + name.encode() + b"\n")
        .decode()
        .strip()
    )
    return git("commit-tree", tree, "-p", base, "-m", name).decode().strip()


def prepare_lfs():
    global payloads, lengths
    payloads = {}
    tree = git("ls-tree", "HEAD")
    entries = []
    for i in range(40):
        data = f"local-{i:02d}\n".encode() * 8192
        key = hashlib.sha256(data).hexdigest()
        payloads[key] = data
        pointer = f"version https://git-lfs.github.com/spec/v1\noid sha256:{key}\nsize {len(data)}\n".encode()
        blob = git("hash-object", "-w", "--stdin", inp=pointer).strip()
        entries.append(b"100644 blob " + blob + f"\tfile-{i:02d}\n".encode())
    lengths = {k: len(v) for k, v in payloads.items()}
    # 首个指针只存在于父提交，最后一个指针重复引用，清单应包含 40 个唯一对象。
    initial = git("mktree", inp=tree + b"".join(entries)).strip()
    parent = git("commit-tree", initial, "-p", "HEAD", "-m", "pointers").strip()
    entries[0] = entries[-1].replace(b"file-39", b"duplicate")
    tip = git("mktree", inp=tree + b"".join(entries)).strip()
    git(
        "update-ref",
        "refs/heads/trunk",
        git("commit-tree", tip, "-p", parent, "-m", "history").strip(),
    )
    git("repack", "-adq")


def prepare():
    # 使用与并发验收相同的固定历史，保留一份没有 LFS 指针的分支变化样本。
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
        cwd=root,
        check=True,
        timeout=150,
    )
    sp.run(
        ["git", "clone", "--bare", "--quiet", "--no-local", str(raw), src],
        env=env,
        check=True,
        timeout=120,
    )

    assert git("symbolic-ref", "HEAD").strip() == b"refs/heads/trunk"
    if args.first_lfs:
        return prepare_lfs()
    global original, advancing, side, initial, raced
    initial = git("rev-parse", "HEAD").decode().strip()
    raced = commit(initial, "during-fetch", b"new revision")
    original = commit("HEAD", "lfs_pointer", pointer)
    advancing = commit(original, "next", b"new object\n")
    side = commit(original, "side", b"unique to deleted branch\n")
    reset("unchanged")
    git("repack", "-adq")


def reset(case, first=False):
    if case == "race":
        for name in ["refs/tags/sample", "refs/notes/sample", "refs/heads/retired"]:
            git("update-ref", "-d", name)
        git("update-ref", "refs/heads/trunk", initial if first else raced)
        return
    advance = case == "advance" and not first
    delete = case == "delete" and not first
    git("update-ref", "refs/tags/sample", original)
    git("update-ref", "refs/notes/sample", original)
    git("update-ref", "refs/heads/trunk", advancing if advance else original)
    if delete:
        git("update-ref", "-d", "refs/heads/retired")
    else:
        git("update-ref", "refs/heads/retired", side)


def refs(d):
    return dict(
        line.split()
        for line in git("for-each-ref", "--format=%(refname) %(objectname)", d=d)
        .decode()
        .splitlines()
    )


def expected(case):
    current = refs(src)
    ids = git("rev-list", "--objects", "--all", "--no-object-names")
    sizes = list(
        map(int, git("cat-file", "--batch-check=%(objectsize)", inp=ids).splitlines())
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
        lfs={key: len(data) for key, data in expected_files(case).items()},
    )


def call(action, job, **extra):
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(180)
        sock.connect(uds)
        sock.sendall(json.dumps(dict(action=action, id=job, **extra)).encode() + b"\n")
        return json.loads(sock.makefile().readline())


def preview(job):
    return call(
        "preview",
        job,
        source=base + project,
        instance=base,
        provider="gitlab-self-managed",
        token="local-test-code",
    )


def attempt(job, fail, case):
    global failing, events, change_during_fetch
    change_during_fetch = case == "race" and fail
    failing = fail
    events = dict(
        git_bytes=0, git_requests=0, pack_response_bytes=0, batch=0, download=0
    )
    start = time.perf_counter_ns()
    result = preview(job)
    events["ms"] = round((time.perf_counter_ns() - start) / 1e6, 2)
    assert events["git_requests"] > 0 and events["batch"] == int(case != "race"), (
        result,
        events,
    )
    if case == "race":
        if fail:
            assert result == {"ok": False, "error": "SNAPSHOT_CHANGED"}, result
            assert not (storage / job / "snapshot.json").exists()
        else:
            assert result["ok"], result
        return events, result
    if fail:
        assert (
            result == {"ok": False, "error": "LFS_BATCH"} and events["download"] == 0
        ), (result, events)
        assert not (storage / job / "snapshot.json").exists()
    else:
        assert result["ok"] and events["download"] == 1, (result, events)
    return events, result


def expected_files(case):
    if case == "first-lfs":
        return payloads
    return {} if case == "race" else {oid: content}


def verify_snapshot(case, job, result):
    snapshot_dir = storage / job
    bare = snapshot_dir / "repo.git"
    source, snapshot = json.loads((snapshot_dir / "snapshot.json").read_text())
    assert source == base + project and snapshot == expected_by_case[case], (
        case,
        snapshot,
    )
    assert (
        refs(bare) == snapshot["refs"]
        and git("symbolic-ref", "HEAD", d=bare).strip() == b"refs/heads/trunk"
    )
    cache = bare / "import-lfs"
    files = expected_files(case)
    if files:
        assert set(cache.iterdir()) == {cache / key for key in files}
        for key, value in files.items():
            assert (cache / key).read_bytes() == value
    for k in ("digest", "branch", "objects", "submodules"):
        assert result["data"][k] == snapshot[k]
    assert int(result["data"]["bytes"]) == snapshot["bytes"]
    assert result["data"]["lfs"] == [
        dict(oid=key, size=str(len(value))) for key, value in sorted(files.items())
    ]
    fsck = git(
        "fsck",
        "--strict",
        "--full",
        "--no-progress",
        "--unreachable",
        "--no-reflogs",
        d=bare,
    )
    counts = len(fsck.splitlines())
    assert counts == 0, (case, counts)
    manifest = hashlib.sha256(json.dumps(snapshot, sort_keys=True).encode()).hexdigest()
    if reference:
        assert reference[case]["manifest"] == manifest
    assert call("cleanup", job)["ok"] and not snapshot_dir.exists()
    assert not list(storage.glob("retry-*"))
    return manifest, counts


def cycle(case, iteration):
    job = uuid.uuid4().hex
    reset(case, first=True)
    cold, _ = attempt(job, True, case)
    reset(case)
    retry, result = attempt(job, False, case)
    manifest, counts = verify_snapshot(case, job, result)
    if args.expect_incremental:
        assert retry["git_bytes"] < cold["git_bytes"] / 10, (case, retry)
        if case != "advance":
            assert retry["pack_response_bytes"] == 0, (case, retry)
    return dict(
        case=case,
        iteration=iteration,
        cold=cold,
        retry=retry,
        manifest=manifest,
        objects=expected_by_case[case]["objects"],
        branch_count=result["data"]["branches"],
        unreachable=counts,
    )


class LfsTrial:
    delay_ms = 40

    def __init__(self, fault):
        self.fault = fault
        self.error = None
        self.start = None
        self.active = self.peak = 0
        self.downloads = set()
        self.batches = []
        self.lock = threading.Lock()
        self.entered = threading.Event()
        self.release = threading.Event()
        self.auth = "Basic " + base64.b64encode(b"oauth2:local-test-code").decode()
        self.keys = sorted(payloads)

    def serve(self, request, path, data):
        auth = request.headers.get_all("Authorization", [])
        if path == lfs_path + "batch":
            if self.start is None:
                self.start = time.perf_counter_ns()
            req = json.loads(data)
            assert request.command == "POST" and auth == [self.auth]
            offset = sum(self.batches)
            keys = self.keys[offset : offset + 32]
            assert keys and req["operation"] == "download"
            assert req["objects"] == [dict(oid=k, size=lengths[k]) for k in keys]
            self.batches.append(len(keys))
            objects = []
            for key in reversed(keys):
                # 同源的非项目下载路径不应自动带上 Git 凭证。
                prefix = "/signed/" if key == self.keys[0] else lfs_path
                action = {"href": base + prefix + key}
                if key == self.keys[1]:
                    action["header"] = {"Authorization": "Bearer local-action"}
                objects.append(
                    dict(oid=key, size=lengths[key], actions={"download": action})
                )
            return request.reply(
                200,
                json.dumps({"objects": objects}).encode(),
                [("Content-Type", "application/vnd.git-lfs+json")],
            )
        key = path.rsplit("/", 1)[1]
        assert request.command == "GET" and key in payloads
        if key == self.keys[0]:
            assert path == "/signed/" + key and not auth
        elif key == self.keys[1]:
            assert auth == ["Bearer local-action"]
        else:
            assert auth == [self.auth]
        with self.lock:
            assert key not in self.downloads
            self.downloads.add(key)
            self.active += 1
            self.peak = max(self.active, self.peak)
            if self.active >= (args.expect_peak or 1):
                self.entered.set()
        try:
            if self.fault == "cancel":
                assert self.release.wait(timeout=15)
            else:
                time.sleep(self.delay_ms / 1000)
            data = payloads[key]
            if key == self.keys[4]:
                if self.fault == "503":
                    return request.reply(503, b"", [])
                if self.fault == "corrupt":
                    data = b"X" + data[1:]
            request.reply(200, data, [("Content-Type", "application/octet-stream")])
        except (BrokenPipeError, ConnectionResetError):
            if not self.fault:
                raise
        finally:
            with self.lock:
                self.active -= 1


def first_lfs(iteration, fault=None):
    global trial, events, change_during_fetch
    trial = LfsTrial(fault)
    change_during_fetch = False
    events = dict(git_bytes=0, git_requests=0, pack_response_bytes=0)
    job = uuid.uuid4().hex
    start = time.perf_counter_ns()
    if fault == "cancel":
        with ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(preview, job)
            try:
                assert trial.entered.wait(timeout=30)
                assert call("cancel", job)["ok"]
                result = pending.result(timeout=10)
            finally:
                trial.release.set()
    else:
        result = preview(job)
    end = time.perf_counter_ns()
    if trial.error is not None:
        raise trial.error
    assert trial.start and events["pack_response_bytes"] > 0, (result, events)
    if fault:
        error = {
            "503": "LFS_DOWNLOAD",
            "corrupt": "LFS_INTEGRITY",
            "cancel": "CANCELLED",
        }[fault]
        assert result == {"ok": False, "error": error}, result
        assert not (storage / job).exists() and not list(storage.glob("incoming-*"))
        assert not list(storage.rglob("import-lfs"))
        assert call("cleanup", job)["ok"] and not list(storage.glob("retry-*"))
        assert call("health", job)["data"]["active"] == []
        return error
    assert (
        result["ok"] and trial.batches == [32, 8] and trial.downloads == set(payloads)
    ), result
    if args.expect_peak is not None:
        assert trial.peak == args.expect_peak, trial.peak
    manifest, unreachable = verify_snapshot("first-lfs", job, result)
    return dict(
        case="first-lfs",
        iteration=iteration,
        manifest=manifest,
        objects=result["data"]["objects"],
        branch_count=result["data"]["branches"],
        batches=trial.batches,
        downloads=len(trial.downloads),
        peak=trial.peak,
        unreachable=unreachable,
        ms=round((end - start) / 1e6, 2),
        lfs_ms=round((end - trial.start) / 1e6, 2),
        **events,
    )


def summarize_lfs(rows):
    assert len({r["manifest"] for r in rows}) == 1
    result = {
        k: rows[0][k]
        for k in ("manifest", "objects", "branch_count", "downloads", "batches")
    }
    for k in ("ms", "lfs_ms", "git_bytes"):
        result[k] = statistics.median(r[k] for r in rows)
    result["peak"] = max(r["peak"] for r in rows)
    result["delay_ms"] = LfsTrial.delay_ms
    result["lfs_bytes"] = sum(lengths.values())
    result["max_unreachable"] = max(r["unreachable"] for r in rows)
    if reference:
        assert reference["first-lfs"]["delay_ms"] == result["delay_ms"]
    result["faults"] = [first_lfs(0, fault) for fault in ("503", "corrupt", "cancel")]
    return {"first-lfs": result}


def summarize(rows):
    result = {}
    for case in cases:
        picked = [r for r in rows if r["case"] == case]
        assert len(set(r["manifest"] for r in picked)) == 1
        part = {k: picked[0][k] for k in ("manifest", "objects", "branch_count")}
        part["max_unreachable"] = max(r["unreachable"] for r in picked)
        for key in ("cold", "retry"):
            part[key] = {
                field: statistics.median(r[key][field] for r in picked)
                for field in picked[0][key]
            }
        result[case] = part
    return result


reference = json.loads(args.baseline.read_text())["summary"] if args.baseline else None
with tempfile.TemporaryDirectory() as repo_root, tempfile.TemporaryDirectory(
    dir="/tmp"
) as work:
    env["GIT_PROJECT_ROOT"] = repo_root
    src = Path(repo_root) / "large.git"
    prepare()
    expected_by_case = {}
    if args.first_lfs:
        cases = ["first-lfs"]
    for case in cases:
        if not args.first_lfs:
            reset(case)
        expected_by_case[case] = expected(case)
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    base = "http://127.0.0.1:" + str(server.server_port)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    uds = work + "/w.sock"
    storage = Path(work) / "storage"
    worker = sp.Popen(
        [binary],
        env=dict(
            PATH=env["PATH"],
            WEB_IMPORT_SOCKET=uds,
            WEB_IMPORT_DIR=str(storage),
            WEB_IMPORT_LFS_ORIGIN="https://local.invalid",
        ),
    )
    try:
        for _ in range(1000):
            if Path(uds).exists():
                break
            assert worker.poll() is None
            time.sleep(0.01)
        rows = []
        for i in range(args.n):
            for case in cases:
                row = first_lfs(i + 1) if args.first_lfs else cycle(case, i + 1)
                print(json.dumps(row), flush=True)
                rows.append(row)
        summary = summarize_lfs(rows) if args.first_lfs else summarize(rows)
        report = dict(
            binary=str(binary),
            sha256=hashlib.sha256(binary.read_bytes()).hexdigest(),
            git=git("version").decode().strip(),
            n=args.n,
            summary=summary,
            runs=rows,
        )
        with args.output.open("x") as out:
            json.dump(report, out, indent=2)
        print(json.dumps(summary, indent=2))
    finally:
        worker.terminate()
        worker.wait(timeout=10)
        server.shutdown()
        server.server_close()
