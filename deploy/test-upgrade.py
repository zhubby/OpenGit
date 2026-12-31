#!/usr/bin/env python3
# [INPUT]: 格式 28、33 的历史二进制及格式 35 的候选，Git 和 PostgreSQL 客户端与服务工具。
# [OUTPUT]: 双库旧版造数、原生回滚、迁移、恢复、撤权复核与损坏拒绝的逐组脱敏 JSON。
# [POS]: 仅在私有临时目录运行，PostgreSQL 仅绑定本轮 Unix socket，从不读取现有实例配置。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
import argparse
import contextlib
import fcntl
import json
import os
import platform
from pathlib import Path
import re
import secrets
import select
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time

import grpc
from upgrade_fixture import Fixture, require, sha

ROOT = Path(__file__).resolve().parents[1]
BASELINES = {
    28: "a996bdc6d5ce0ac081c9c643c4f7aaa342c601e2",
    33: "6a714a95d4eb644fbff2d53aaaf2f8af9c02f6e4",
}
ENGINES = ("postgres", "sqlite")


def hashes(directory):
    return {
        name: sha((directory / name).read_bytes())
        for name in ["opengit", "git-remote-opengit"]
    }


def build_legacy(root, fmt):
    """只使用指定 Git 对象，分开两版 Cargo 缓存，防止复用同版本号的不同协议。"""
    final = root / f"bin{fmt}"
    root.mkdir(parents=True, exist_ok=True)
    require(not final.exists(), "refusing to overwrite " + str(final))
    commit = BASELINES[fmt]
    with tempfile.TemporaryDirectory(prefix=f"src-{fmt}-", dir=root) as folder:
        work = Path(folder)
        archive = work / "source.tar"
        subprocess.run(
            [
                "git",
                "archive",
                "-o",
                archive,
                commit,
                "Cargo.toml",
                "Cargo.lock",
                "crates",
                "proto",
                "src",
            ],
            cwd=ROOT,
            check=True,
        )
        subprocess.run(["tar", "-xf", archive, "-C", work], check=True)
        target = root / f"cargo{fmt}"
        subprocess.run(
            [
                "cargo",
                "build",
                "--locked",
                "--manifest-path",
                work / "Cargo.toml",
                "--target-dir",
                target,
                "--bin",
                "opengit",
                "--bin",
                "git-remote-opengit",
            ],
            cwd=work,
            env=dict(os.environ, CARGO_PROFILE_DEV_DEBUG="0", CARGO_INCREMENTAL="0"),
            check=True,
        )
        binaries = work / "bin"
        binaries.mkdir()
        for name in ["opengit", "git-remote-opengit"]:
            shutil.copy2(target / "debug" / name, binaries / name)
        (binaries / "source.json").write_text(
            json.dumps(dict(commit=commit, sha256=hashes(binaries))) + "\n"
        )
        binaries.rename(final)


def check_legacy(old, fmt):
    manifest = json.loads((old / "source.json").read_bytes())
    require(
        manifest == dict(commit=BASELINES[fmt], sha256=hashes(old)),
        "legacy source or binary mismatch",
    )


def bindings(work, historical):
    proto = ROOT / "proto"
    extra = []
    if historical:
        legacy = work / "snippets.proto"
        legacy.write_bytes(
            subprocess.check_output(
                ["git", "show", BASELINES[28] + ":proto/snippets.proto"], cwd=ROOT
            )
        )
        extra = ["-I", work, legacy]
    subprocess.run(
        [
            sys.executable,
            "-m",
            "grpc_tools.protoc",
            "-I",
            proto,
            "--python_out=" + str(work),
            "--grpc_python_out=" + str(work),
            *extra,
            *sorted(proto.glob("*.proto")),
        ],
        check=True,
    )
    sys.path.insert(0, str(work))
    import opengit_pb2_grpc
    from google.protobuf import symbol_database

    db = symbol_database.Default()
    return opengit_pb2_grpc.OpenGitStub, lambda kind, **kw: db.GetSymbol(
        "opengit.v1." + kind
    )(**kw)


def pg(work, *args):
    return subprocess.check_output(
        args,
        text=True,
        timeout=90,
        env=dict(
            PATH=os.environ["PATH"],
            PGHOST=str(work),
            LC_ALL="C",
            PGDATABASE="postgres",
            PGCONNECT_TIMEOUT="5",
        ),
    ).strip()


@contextlib.contextmanager
def cluster(work):
    path = work / "pg"
    pg(
        work,
        "initdb",
        "-D",
        path,
        "--locale=C",
        "--no-sync",
        "-E",
        "UTF8",
        "--auth-local=trust",
        "--auth-host=reject",
    )
    pg(
        work,
        "pg_ctl",
        "-D",
        path,
        "-l",
        work / "postgres.log",
        "-o",
        f"-k {work} -c listen_addresses=''",
        "-w",
        "start",
    )
    try:
        yield
    finally:
        pg(work, "pg_ctl", "-D", path, "-m", "fast", "-w", "stop")


class Volume:
    def __init__(self, work, name, engine):
        self.work = work
        self.name = name
        self.engine = engine
        self.path = work / name
        self.env = {
            "OPENGIT_DATA": str(self.path),
            "OPENGIT_DATABASE": engine,
            "OPENGIT_LISTEN": "127.0.0.1:0",
            "OPENGIT_GIT_HTTP_LISTEN": "127.0.0.1:0",
            "OPENGIT_VERIFY_INTERVAL_SECONDS": "0",
            "OPENGIT_GC_INTERVAL_SECONDS": "0",
        }
        if engine == "postgres":
            pg(work, "createdb", name)
            self.env["OPENGIT_DATABASE_URL"] = (
                f"host={work} dbname={name} sslmode=disable"
            )

    def sql(self, query):
        if self.engine == "postgres":
            return pg(
                self.work,
                "psql",
                "-XAtq",
                "-v",
                "ON_ERROR_STOP=1",
                "-d",
                self.name,
                "-c",
                query,
            ).splitlines()
        with contextlib.closing(
            sqlite3.connect((self.path / "meta.db").as_uri() + "?mode=rw", uri=True)
        ) as db:
            with db:
                return ["|".join(map(str, row)) for row in db.execute(query)]

    def history(self, fmt):
        actual = self.sql(
            "SELECT version,checksum FROM schema_migrations ORDER BY version"
        )
        root = ROOT / "crates/core/src"
        names = ["schema.sql" if self.engine == "sqlite" else "postgres.sql"]
        names += re.findall(
            'include_str!\\("([^"]+\\.sql)"\\)',
            (root / "migrations.rs").read_text().split("pub(crate) const CURRENT")[0],
        )
        expected = [
            f"{i}|{sha((root/name).read_bytes())}"
            for i, name in enumerate(names[:fmt], 1)
        ]
        require(
            len(expected) == fmt and actual == expected,
            "migration history or hash changed",
        )
        return actual

    def offline(self, binary, *args, expect_error=None, **extra):
        result = subprocess.run(
            [binary / "opengit", *args],
            env={**self.env, **extra},
            text=True,
            capture_output=True,
            timeout=60,
        )
        if expect_error is not None:
            require(
                result.returncode > 0 and expect_error in result.stderr,
                f"{args[0]} did not reject {expect_error!r}: {result.stderr[:250]}",
            )
        elif result.returncode:
            raise RuntimeError(f"{args[0]} failed: {result.stderr[:280]}")

    def copy_from(self, archive):
        shutil.copytree(archive / "volume", self.path)
        if self.engine == "postgres":
            pg(
                self.work,
                "pg_restore",
                "-e",
                "--no-owner",
                "-d",
                self.name,
                archive / "postgres.dump",
            )

    def save(self, dest):
        shutil.copytree(self.path, dest / "volume")
        if self.engine == "postgres":
            pg(self.work, "pg_dump", "-Fc", "-f", dest / "postgres.dump", self.name)

    @contextlib.contextmanager
    def start(self, binary, fixture, stub, schema):
        env = {**self.env, "OPENGIT_BOOTSTRAP": fixture.bootstrap}
        with subprocess.Popen(
            [binary / "opengit"], env=env, stdout=subprocess.PIPE, text=True
        ) as child:
            try:
                require(
                    select.select([child.stdout], [], [], 30)[0], "Core startup timeout"
                )
                line = child.stdout.readline().split()
                require(
                    len(line) >= 3
                    and line[1].startswith("127.0.0.1:")
                    and line[2].startswith("http=127.0.0.1:"),
                    "Core startup failed",
                )
                fixture.host = line[1]
                fixture.http = line[2].split("=")[-1]
                fixture.binary = binary
                with grpc.insecure_channel(fixture.host) as channel:
                    fixture.channel = channel
                    fixture.stub = stub(channel)
                    health = fixture.call("Health", fixture.msg("Empty"))
                    require(
                        health.ready
                        and health.version == ("1.18.5" if schema == 35 else "1.14.11"),
                        "unexpected running version",
                    )
                    yield
                    health = fixture.owner("Stats")
                    require(
                        health.schema_version == schema
                        and health.database == self.engine,
                        "unexpected database or schema",
                    )
            finally:
                if child.poll() is None:
                    child.terminate()
                    try:
                        child.wait(timeout=8)
                    except subprocess.TimeoutExpired:
                        child.kill()


def interrupt(vol, binary, *args, wait_until):
    with subprocess.Popen(
        [binary / "opengit", *args], env=vol.env, stdout=subprocess.DEVNULL
    ) as child:
        try:
            deadline = time.monotonic() + 15
            while child.poll() is None and time.monotonic() < deadline:
                if wait_until():
                    child.kill()
                    require(
                        child.wait(timeout=5) < 0, "child finished before interruption"
                    )
                    return
                time.sleep(0.001)
            raise RuntimeError("missed interruption point")
        finally:
            if child.poll() is None:
                child.kill()


def interrupt_start(vol, binary, *args):
    # 把进程暂停在启动事务入口，在真正取得实例锁后终止目标子进程。
    with contextlib.ExitStack() as stack:
        if vol.engine == "sqlite":
            db = stack.enter_context(
                contextlib.closing(sqlite3.connect(vol.path / "meta.db"))
            )
            db.execute("BEGIN IMMEDIATE")
        else:
            client = stack.enter_context(
                subprocess.Popen(
                    ["psql", "-XAtq", "-v", "ON_ERROR_STOP=1", "-d", vol.name],
                    env=dict(PATH=os.environ["PATH"], PGHOST=str(vol.work), LC_ALL="C"),
                    text=True,
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                )
            )
            stack.callback(client.terminate)
            client.stdin.write(
                "BEGIN; SELECT pg_advisory_xact_lock(1330071892); SELECT 1;\n"
            )
            client.stdin.flush()
            require(
                select.select([client.stdout], [], [], 10)[0]
                and client.stdout.readline().strip() == ""
                and client.stdout.readline().strip() == "1",
                "PostgreSQL write barrier",
            )
        lock = stack.enter_context((vol.path / "instance.lock").open("rb"))

        def owns_lock():
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                fcntl.flock(lock, fcntl.LOCK_UN)
            except BlockingIOError:
                return True
            return False

        # 首次探测延后，避免抢占子进程的非阻塞锁。
        ready = time.monotonic() + 0.1
        interrupt(
            vol,
            binary,
            *args,
            wait_until=lambda: time.monotonic() >= ready and owns_lock(),
        )


def test_rejection(vol, source, fmt, binary):
    vol.copy_from(source)
    if vol.engine == "postgres":
        marker = vol.path / "postgres.id"
        saved = marker.read_bytes()
        marker.write_text(secrets.token_hex(16))
        vol.offline(binary, "migrate", expect_error="volume mismatch")
        marker.write_bytes(saved)
    history = vol.history(fmt)
    interrupt_start(vol, binary, "migrate")
    require(vol.history(fmt) == history, "interrupted migration wrote data")
    vol.sql("UPDATE schema_migrations SET checksum='bad' WHERE version=2")
    vol.offline(binary, "migrate", expect_error="checksum mismatch")
    vol.sql("DELETE FROM schema_migrations WHERE version=2")
    vol.offline(binary, "migrate", expect_error="incomplete migration history")
    # 在最后一步制造 DDL 冲突，验证此前全部迁移和邮箱回填一起回滚。
    digest = history[1].split("|")[1]
    vol.sql(f"INSERT INTO schema_migrations VALUES(2,'{digest}',0)")
    vol.sql("CREATE TABLE search_documents_legacy (id BIGINT)")
    vol.offline(binary, "migrate", expect_error="migration 35")
    vol.history(fmt)
    vol.sql("DROP TABLE search_documents_legacy")
    vol.offline(binary, "migrate")
    vol.history(35)


def manifest_check(snapshot):
    manifest = snapshot / "manifest.json"
    for filename, digest in json.loads(manifest.read_bytes()).items():
        require(sha((snapshot / filename).read_bytes()) == digest, "backup manifest")
    return sha(manifest.read_bytes())


def damage_checks(vol, snapshot, fixture, binary):
    targets = [
        ("manifest", snapshot / "manifest.json"),
        ("asset", snapshot / "blobs" / fixture.asset_id),
        ("attachment", snapshot / "blobs" / next(iter(fixture.attachments))),
        (
            "object",
            next(
                p
                for p in (snapshot / "repos" / fixture.repo / "objects").rglob("*")
                if p.is_file()
            ),
        ),
    ]
    for kind, path in targets:
        damaged = vol.work / f"damaged_{kind}"
        shutil.copytree(snapshot, damaged)
        victim = damaged / path.relative_to(snapshot)
        if kind == "manifest":
            manifest = json.loads(victim.read_bytes())
            manifest["meta.db"] = "0" * 64
            victim.write_text(json.dumps(manifest))
        elif kind == "object":
            victim.unlink()
        else:
            victim.write_bytes(bytes(victim.stat().st_size))
        vol.offline(
            binary, "restore-repo", damaged, fixture.repo, expect_error="manifest"
        )
        target = Volume(vol.work, f"refused_{kind}", vol.engine)
        target.offline(
            binary,
            "restore",
            damaged,
            expect_error="manifest",
            OPENGIT_RECOVERY_TOKEN=secrets.token_hex(32),
        )
        require(not target.path.exists(), "invalid restore target published")
    vol.offline(
        binary,
        "restore",
        snapshot,
        expect_error="destination exists",
        OPENGIT_RECOVERY_TOKEN=secrets.token_hex(32),
    )
    vol.offline(binary, "verify")


def repo_restore(vol, snapshot, fixture, binary, stub):
    if fixture.attachments:
        item = next(iter(fixture.attachments))
        require(
            all(
                re.fullmatch("[a-f0-9]{32}", v)
                for v in [item, fixture.repo, fixture.other]
            ),
            "invalid fixture IDs",
        )
        vol.sql(
            f"UPDATE issue_attachments SET repo='{fixture.other}' WHERE id='{item}'"
        )
        vol.offline(
            binary,
            "restore-repo",
            snapshot,
            fixture.repo,
            expect_error="attachment belongs to another repository",
        )
        vol.sql(f"UPDATE issue_attachments SET repo='{fixture.repo}' WHERE id='{item}'")
    with vol.start(binary, fixture, stub, 35):
        fixture.owner(
            "SetCollaborator", "Grant", repo=fixture.repo, login="bob", role=1
        )
        fixture.owner(
            "Comment", "Discussion", repo=fixture.repo, number=1, body="after snapshot"
        )
    # 模拟文件切换已完成、数据库标记尚未提交时的断电状态。
    pending = vol.path / "restore-repo.pending"
    for path in ["repos", "blobs", "old/repos", "old/blobs"]:
        (pending / path).mkdir(parents=True)
    intent = dict(
        uid=secrets.token_hex(16), repo=fixture.repo, assets=[fixture.asset_id]
    )
    (pending / "intent.json").write_text(json.dumps(intent))
    tree = vol.path / "repos" / fixture.repo
    tree.rename(pending / "old/repos" / fixture.repo)
    tree.mkdir()
    blob = vol.path / "blobs" / fixture.asset_id
    blob.rename(pending / "old/blobs" / fixture.asset_id)
    blob.write_bytes(b"uncommitted")
    vol.offline(binary, "verify")
    require(
        not pending.exists()
        and (tree / "HEAD").exists()
        and blob.read_bytes() == fixture.asset,
        "interrupted repository switch",
    )
    vol.offline(binary, "restore-repo", snapshot, fixture.repo)
    require(vol.sql("SELECT count(*) FROM comments") == ["2"], "preview wrote comments")
    vol.offline(binary, "restore-repo", snapshot, fixture.repo, "--replace")
    vol.offline(binary, "verify")
    with vol.start(binary, fixture, stub, 35):
        fixture.check(35, after_repo_restore=True)


def portable_restore(target, snapshot, fixture, binary, stub, epoch):
    started = time.monotonic()
    recovery = secrets.token_hex(32)
    target.offline(binary, "restore", snapshot, OPENGIT_RECOVERY_TOKEN=recovery)
    target.offline(binary, "verify")
    target.history(35)
    require((target.path / "local-only").is_file(), "missing local-only")
    require(
        target.sql("SELECT value FROM settings WHERE key='epoch'") != epoch,
        "epoch not rotated",
    )
    for table in [
        "invitations",
        "ssh_keys",
        "two_factor_methods",
        "two_factor_recovery_codes",
    ]:
        require(target.sql(f"SELECT count(*) FROM {table}") == ["0"], "stale " + table)
    with target.start(binary, fixture, stub, 35):
        fixture.token = recovery
        fresh = fixture.owner(
            "MintToken", "TokenSpec", name="restored", role=5, ttl=3600
        )
        recovery_id = next(
            t.id for t in fixture.owner("ListTokens").tokens if t.name == "recovery"
        )
        fixture.token = fresh.token
        fixture.owner("RevokeToken", "Key", id=recovery_id)
        fixture.check(35, restored=True)
    target.offline(binary, "allow-remote")
    require(not (target.path / "local-only").exists(), "remote gate")
    return round(time.monotonic() - started, 3)


def exercise(work, engine, fmt, old, binary, stub, msg):
    fixture = Fixture(fmt, msg, engine)
    source = Volume(work, "legacy", engine)
    native = work / "native"
    report = fixture.report
    report.update(
        engine=engine,
        sourceCommit=BASELINES[fmt],
        sourceHash=sha((old / "opengit").read_bytes()),
        candidateHash=sha((binary / "opengit").read_bytes()),
        candidateAdapterHash=sha((binary / "git-remote-opengit").read_bytes()),
        sourceAdapterHash=sha((old / "git-remote-opengit").read_bytes()),
        postgres=pg(work, "psql", "-XAtq", "-c", "SHOW server_version"),
    )
    require(report["postgres"].startswith("17."), "expected PostgreSQL 17")
    report["host"] = platform.system() + "-" + platform.machine()
    with source.start(old, fixture, stub, fmt):
        fixture.seed()
        fixture.check(fmt)
    stopped = time.monotonic()
    report["stoppedAtUtc"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    require(
        not any((source.path / "pending").iterdir())
        and not (source.path / "restore-repo.pending").exists(),
        "unresolved writes",
    )
    require(
        source.sql("SELECT count(*) FROM invitations") == ["1"],
        "missing source invitation",
    )
    if fmt == 28:
        require(source.sql("SELECT count(*) FROM snippets") == ["1"], "legacy snippet")
    source.offline(old, "verify")
    source.history(fmt)
    source.save(native)
    source.offline(old, "backup", work / "portable_old")
    report["sourceManifest"] = manifest_check(work / "portable_old")
    rollback = Volume(work, "rollback", engine)
    before = time.monotonic()
    rollback.copy_from(native)
    with rollback.start(old, fixture, stub, fmt):
        fixture.check(fmt)
    if fixture.defer_bind:
        require(
            rollback.sql(
                "SELECT count(*) FROM issue_attachments WHERE number=0 AND comment=0"
            )
            == ["2"],
            "unbound attachments",
        )
        for key, (_, body) in fixture.attachments.items():
            require(
                (rollback.path / "blobs" / key).read_bytes() == body,
                "legacy upload bytes",
            )
        report["legacyBinding"] = (
            "unsupported-postgres-json-decoding-bind-after-upgrade"
        )
    report["rollbackSeconds"] = round(time.monotonic() - before, 3)
    old_epoch = source.sql("SELECT value FROM settings WHERE key='epoch'")
    live = Volume(work, "upgrade", engine)
    live.copy_from(native)
    live.offline(binary, "migrate")
    migration = live.history(35)
    require(
        live.sql("SELECT count(*) FROM search_documents WHERE kind='snippet'") == ["0"],
        "stale snippets",
    )
    catalog = "sqlite_master" if engine == "sqlite" else "information_schema.tables"
    column = "name" if engine == "sqlite" else "table_name"
    require(
        live.sql(
            f"SELECT count(*) FROM {catalog} WHERE {column} IN ('snippets','snippet_versions')"
        )
        == ["0"],
        "legacy tables",
    )
    live.offline(binary, "migrate")
    require(live.history(35) == migration, "non-idempotent migration")
    live.offline(binary, "verify")
    require(
        live.sql("SELECT value FROM settings WHERE key='epoch'") == old_epoch,
        "upgrade changed epoch",
    )
    interrupt_start(live, binary)
    for _ in range(2):
        with live.start(binary, fixture, stub, 35):
            if fixture.defer_bind:
                for key, (comment, _) in fixture.attachments.items():
                    fixture.bind(key, comment)
                fixture.defer_bind = False
            if fmt == 28 and not fixture.attachments:
                fixture.add_attachment(0)
                fixture.add_attachment(fixture.comment)
                report["candidateAttachmentSha256"] = [
                    sha(body) for _, body in fixture.attachments.values()
                ]
            fixture.check(35)
    report["stopToVerifiedSeconds"] = round(time.monotonic() - stopped, 3)
    report["schema"] = 35
    report["migrationSha256"] = sha("\n".join(migration).encode())
    test_rejection(Volume(work, "broken", engine), native, fmt, binary)
    # 等待备份暂存目录中确实生成 meta.db，发布前中断并用相同目标重试。
    backup_dir = work / "snapshots"
    backup_dir.mkdir()
    snapshot = backup_dir / "candidate_snapshot"
    interrupt(
        live,
        binary,
        "backup",
        snapshot,
        wait_until=lambda: any(
            p.name != snapshot.name and (p / "meta.db").exists()
            for p in backup_dir.iterdir()
        ),
    )
    require(not snapshot.exists(), "incomplete backup published")
    live.offline(binary, "verify")
    live.offline(binary, "backup", snapshot)
    report["candidateManifest"] = manifest_check(snapshot)
    damage_checks(live, snapshot, fixture, binary)
    repo_restore(live, snapshot, fixture, binary, stub)
    report["checks"] = [
        "legacy-seed",
        "native-rollback",
        "double-migration",
        "restart",
        "interrupted-backup",
        "interrupted-migration-start",
        "interrupted-restart",
        "history-gap",
        "history-hash",
        "failed-migration-retry",
        "damaged-manifest",
        "missing-git-object",
        "damaged-asset",
        "damaged-issue-attachment",
        "existing-target",
        "interrupted-repository-switch",
        "repository-preview",
        "repository-replace",
        "stale-receipt",
        "post-backup-downgrade-and-write-denial",
        "event-resume-and-epoch-reset",
        "ssh-and-invitation-reset",
        "mail-and-webhook-reset",
        "issue-and-comment-bindings",
        "cross-repo-attachment-id",
    ]
    if engine == "postgres":
        report["checks"].append("volume-mismatch")
    if fmt == 33:
        report["checks"].extend(["totp"])
    else:
        report["checks"].extend(["placeholder-email", "snippet-cleanup"])
    report["restoredSeconds"] = {}
    for dest in ENGINES:
        target = Volume(work, "restored_" + dest, dest)
        report["restoredSeconds"][dest] = portable_restore(
            target, snapshot, fixture, binary, stub, old_epoch
        )
    report["status"] = "passed"
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bin", type=Path, default=ROOT / "target/release")
    parser.add_argument(
        "--legacy", type=Path, required=True, help="含 bin28/、bin33/ 的目录"
    )
    parser.add_argument(
        "--build-legacy",
        action="store_true",
        help="从两个指定提交构建旧程序并登记来源，拒绝覆盖现有 bin 目录",
    )
    parser.add_argument("--engine", choices=ENGINES)
    parser.add_argument("--schema", type=int, choices=BASELINES)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    require(not args.output.exists(), "use a new report path")
    formats = [args.schema] if args.schema else [33, 28]
    legacy = args.legacy.resolve()
    for fmt in formats:
        if args.build_legacy:
            build_legacy(legacy, fmt)
        check_legacy(legacy / f"bin{fmt}", fmt)
    candidate = hashes(args.bin)
    with tempfile.TemporaryDirectory(prefix="og-upgrade-", dir="/tmp") as folder:
        stub, msg = bindings(Path(folder), 28 in formats)
        reports = []
        for fmt in formats:
            old = legacy / f"bin{fmt}"
            for engine in [args.engine] if args.engine else ENGINES:
                print(f"Testing {fmt} → 35 on {engine}", flush=True)
                with tempfile.TemporaryDirectory(prefix="og-case-", dir="/tmp") as case:
                    work = Path(case)
                    with cluster(work):
                        result = exercise(
                            work, engine, fmt, old, args.bin.resolve(), stub, msg
                        )
                check_legacy(old, fmt)
                require(
                    hashes(args.bin) == candidate,
                    "candidate binaries changed during test",
                )
                reports.append(result)
                print(f"Passed {fmt} → 35 on {engine}", flush=True)
    with args.output.open("x") as out:
        json.dump(reports, out, indent=2)
        out.write("\n")


if __name__ == "__main__":
    main()
