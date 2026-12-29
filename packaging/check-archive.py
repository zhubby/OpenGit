#!/usr/bin/env python3
# [INPUT]: PATH 中的 opengit、og、restic、jq，附加 --s3 时需要 rclone
# [OUTPUT]: 通过账号邮箱激活的隔离实例、加密归档、保留边界和整库恢复回归结果
# [POS]: 只使用临时 SQLite、本机目录和回环 S3，不继承用户配置或云凭证
# [PROTOCOL]: Update this header on change, then check AGENTS.md
import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import tempfile
import time

SCRIPT = Path(__file__).with_name("opengit-archive.sh").resolve()


def run(env, *args, success=True):
    proc = subprocess.run(args, cwd=env["HOME"], env=env, capture_output=True, text=True, timeout=90)
    if success != (proc.returncode == 0):
        raise AssertionError((args[:2], proc.returncode, proc.stderr))
    return proc.stdout


@contextmanager
def service(env, *args):
    proc = subprocess.Popen(args, cwd=env["HOME"], env=env, stdout=subprocess.PIPE, text=True)
    try:
        yield proc
    finally:
        proc.terminate()
        proc.wait(timeout=15)
        proc.stdout.close()


@contextmanager
def store(root, env, use_s3):
    if not use_s3:
        yield dict(env, RESTIC_REPOSITORY=str(root / "archive"))
        return
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    (root / "s3" / "archive").mkdir(parents=True)
    access, secret = secrets.token_hex(10), secrets.token_hex(20)
    endpoint = f"127.0.0.1:{port}"
    # 仅测试临时租户。不要把开发者的 rclone 配置或 AWS 环境带入回归。
    with service(dict(env, RCLONE_AUTH_KEY=f'"{access},{secret}"'),
                 "rclone", "serve", "s3", str(root / "s3"), "--addr", endpoint,
                 "--config", os.devnull) as proc:
        for _ in range(100):
            if proc.poll() is not None:
                raise AssertionError("S3 进程提前退出")
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=1):
                    break
            except OSError:
                time.sleep(0.05)
        else:
            raise AssertionError("S3 进程启动超时")
        yield dict(env, RESTIC_REPOSITORY=f"s3:http://{endpoint}/archive",
                   AWS_ACCESS_KEY_ID=access, AWS_SECRET_ACCESS_KEY=secret,
                   AWS_DEFAULT_REGION="us-east-1", AWS_EC2_METADATA_DISABLED="true")


def exercise(root, env):
    password = root / "password"
    password.write_text(secrets.token_hex(32))
    env.update(RESTIC_PASSWORD_FILE=str(password), OPENGIT_ARCHIVE_INSTANCE="one")
    run(env, "restic", "init")
    stage = root / "plain snapshots"
    stage.mkdir(mode=0o700)
    env.update(OPENGIT_BACKUP_DIR=str(stage), OPENGIT_DATABASE="sqlite",
               OPENGIT_DATA=str(root / "source"), OPENGIT_CONFIG_DIR=str(root / "config"),
               OPENGIT_LISTEN="127.0.0.1:0", OPENGIT_PLAINTEXT="1",
               OPENGIT_BOOTSTRAP=secrets.token_hex(32))
    with service(env, "opengit") as server:
        env["OPENGIT_HOST"] = server.stdout.readline().split()[1]
        run(env, "og", "auth", "activate", "alice", "--email", "alice@example.com")
        del env["OPENGIT_BOOTSTRAP"]
        run(env, "og", "repo", "create", "demo", "--add-readme")
        run(env, "og", "-R", "alice/demo", "issue", "create", "-t", "first")
        refs = json.loads(run(env, "og", "-R", "alice/demo", "branch", "list", "--json"))
        (root / "payload").write_bytes(secrets.token_bytes(1024 * 1024))
        run(env, "og", "-R", "alice/demo", "commit", "create", "--branch", "main",
            "--expected", dict(refs)["main"], "-m", "blob", "--put", "payload=payload")
        password.chmod(0o644)
        run(env, SCRIPT, "backup", success=False)
        assert not list(stage.iterdir())
        password.chmod(0o600)
        first = json.loads(run(env, SCRIPT, "backup"))
        other = dict(env, OPENGIT_ARCHIVE_INSTANCE="two")
        peer = json.loads(run(other, SCRIPT, "backup"))
        run(env, "og", "-R", "alice/demo", "issue", "create", "-t", "second")
        last = json.loads(run(env, SCRIPT, "backup"))
        # 模拟 restic 写出了带临时标签的快照，但以部分成功状态 3 退出。
        fault = root / "fail"
        fault.mkdir()
        wrapper = fault / "restic"
        wrapper.write_text(
            '#!/bin/sh\nPATH="$REAL_PATH"\nrestic "$@" || exit $?\n'
            'case " $* " in *" backup "*) exit 3 ;; esac\n'
        )
        wrapper.chmod(0o700)
        run(dict(env, PATH=f"{fault}:{env['PATH']}", REAL_PATH=env["PATH"]),
            SCRIPT, "backup", success=False)
    pending = json.loads(run(env, "restic", "snapshots", "--json", "--tag", "opengit-pending"))
    assert len(pending) == 1
    completed = {s["id"]: s for s in json.loads(run(env, SCRIPT, "list"))}
    added = [completed[s["snapshot_id"]]["summary"]["data_added"] for s in (first, last)]
    assert added[0] > 1024 * 1024 and added[1] < 1024 * 1024, added
    print("首次和新增工单后的归档新增字节数", added)
    assert len(json.loads(run(env, SCRIPT, "list"))) == 2
    assert len(json.loads(run(other, SCRIPT, "list"))) == 1
    bad = root / "wrong"
    bad.write_text(secrets.token_hex(32))
    run(dict(env, RESTIC_PASSWORD_FILE=str(bad)), SCRIPT, "list", success=False)
    assert first["manifest_sha256"] != last["manifest_sha256"]
    destination = root / "copy"
    restore = [SCRIPT, "restore", last["snapshot_id"], last["manifest_sha256"], destination]
    run(other, *restore, success=False)
    run(env, SCRIPT, "restore", last["snapshot_id"], "0" * 64, destination, success=False)
    assert not destination.exists()
    run(env, *restore)
    run(env, *restore, success=False)
    assert hashlib.sha256((destination / "manifest.json").read_bytes()).hexdigest() == last["manifest_sha256"]
    recovered = dict(env, OPENGIT_DATA=str(root / "recovered"), OPENGIT_RECOVERY_TOKEN=secrets.token_hex(32))
    run(recovered, "opengit", "restore", destination)
    run(recovered, "opengit", "verify")
    recovered["OPENGIT_TOKEN"] = recovered.pop("OPENGIT_RECOVERY_TOKEN")
    with service(recovered, "opengit") as server:
        recovered["OPENGIT_HOST"] = server.stdout.readline().split()[1]
        item = json.loads(run(recovered, "og", "-R", "alice/demo", "issue", "view", "2", "--json"))
        assert item["title"] == "second"
    run(env, SCRIPT, "retain", "0", "--apply", success=False)
    run(env, SCRIPT, "retain", "1", "--prune", success=False)
    run(dict(env, OPENGIT_ARCHIVE_INSTANCE="one,two"), SCRIPT, "retain", "1", "--apply", success=False)
    run(env, SCRIPT, "retain", "1")
    assert len(json.loads(run(env, SCRIPT, "list"))) == 2
    run(env, SCRIPT, "retain", "1", "--apply")
    assert [s["id"] for s in json.loads(run(env, SCRIPT, "list"))] == [last["snapshot_id"]]
    assert [s["id"] for s in json.loads(run(other, SCRIPT, "list"))] == [peer["snapshot_id"]]
    assert all((stage / s["name"] / "manifest.json").is_file() for s in (first, last, peer))
    after = json.loads(run(env, "restic", "snapshots", "--json", "--tag", "opengit-pending"))
    assert after == pending
    run(env, "restic", "check", "--read-data")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--s3", action="store_true", help="使用本机 rclone 回环 S3")
    args = parser.parse_args()
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="og-archive-") as tmp:
        clean = {"HOME": tmp, "PATH": os.environ["PATH"], "TMPDIR": tmp}
        with store(Path(tmp), clean, args.s3) as settings:
            exercise(Path(tmp), settings)
    print("回环 S3" if args.s3 else "本地目录", "加密归档、身份隔离、保留预演、整库恢复和读取通过")
