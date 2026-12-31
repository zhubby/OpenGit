#!/usr/bin/env python3
# [INPUT]: 格式 33 的历史二进制、宿主候选、解包后的双架构 Linux 离线包与已加载镜像。
# [OUTPUT]: 汇总同一 SQLite 快照在 Linux ARM64、AMD64 上恢复后实际读写与权限验证的脱敏 JSON。
# [POS]: 在私有临时目录生成一次性数据，经标准输入交给无网络、无宿主挂载的容器。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
import argparse
import json
from pathlib import Path
import platform
import re
import runpy
import secrets
import subprocess
import tarfile
import tempfile
import time

from upgrade_fixture import Fixture, require, sha

UPGRADE = runpy.run_path(str(Path(__file__).resolve().with_name("test-upgrade.py")))
VERSION = "1.18.5"
RESTORE = r"""
set -eu
umask 077
cd /tmp
mkdir /tmp/run
cd /tmp/run
tar -xf -
export OPENGIT_DATA=/tmp/run/target OPENGIT_CONFIG_DIR=/tmp/run/client
export OPENGIT_HOST=127.0.0.1:50051 OPENGIT_PLAINTEXT=1
test ! -e "$OPENGIT_DATA"
test "$(sha256sum /usr/local/bin/opengit | cut -d' ' -f1)" = "$(cat binary.sha)"
test "$(sha256sum snapshot/manifest.json | cut -d' ' -f1)" = "$(cat manifest.sha)"
OPENGIT_RECOVERY_TOKEN="$(cat recovery)" opengit restore /tmp/run/snapshot >&2
test -f target/local-only
opengit verify >&2
if OPENGIT_LISTEN=0.0.0.0:50051 opengit >blocked.log 2>&1; then exit 66; fi
grep -q 'review restored grants before remote access' blocked.log
opengit >service.log 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; wait "$pid" || true' EXIT
export OPENGIT_TOKEN="$(cat recovery)"
for retry in $(seq 1 60); do
   if og admin stats --json > stats.json 2>/dev/null; then break; fi
   sleep 0.2
done
if OPENGIT_TOKEN="$(cat original)" og admin stats >/dev/null 2>&1; then exit 68; fi
og auth token create recovered --role 5 --ttl 1800 -o /tmp/run/active >/dev/null
id=$(og auth token list | awk '$2=="recovery"{print $1}')
test -n "$id"
export OPENGIT_TOKEN="$(cat active)"
og auth token revoke "$id" --yes >/dev/null
if OPENGIT_TOKEN="$(cat recovery)" og admin stats >/dev/null 2>&1; then exit 69; fi
og repo view alice/demo --json > repo.json
og repo collaborators -R alice/demo --json > before.json
og repo grant bob --role read -R alice/demo >/dev/null
og repo collaborators -R alice/demo --json > after.json
og commit list -R alice/demo --json > main.json
og commit list -R alice/demo --revision topic --json > topic.json
og issue view 1 --comments -R alice/demo --json > issue.json
og release download v1 release.txt -R alice/demo -o /tmp/run/release.txt >/dev/null
sha256sum -c expected.sha >/dev/null
og search index rebuild --repo alice/demo --wait >/dev/null
og search run upgrade_marker_line --repos alice/demo --json > search.json
kill "$pid"; wait "$pid" || true
trap - EXIT
opengit verify >&2
test -f target/local-only
tar -cf - repo.json before.json after.json main.json topic.json issue.json search.json stats.json
"""


def prepare(work, old, candidate):
    stub, msg = UPGRADE["bindings"](work, False)
    item = Fixture(33, msg, "sqlite")
    vol = UPGRADE["Volume"](work, "data", "sqlite")
    with vol.start(old, item, stub, 33):
        item.seed()
        item.check(33)
    vol.history(33)
    vol.offline(old, "verify")
    vol.offline(candidate, "migrate")
    vol.history(35)
    vol.offline(candidate, "verify")
    with vol.start(candidate, item, stub, 35):
        item.check(35)
    snapshot = work / "snapshot"
    vol.offline(candidate, "backup", snapshot)
    manifest = UPGRADE["manifest_check"](snapshot)
    lfs_dir = snapshot / "repos" / item.repo / "lfs" / "objects"
    objects = [
        p.relative_to(snapshot)
        for p in lfs_dir.rglob("*")
        if p.is_file() and sha(p.read_bytes()) == sha(item.lfs)
    ]
    require(len(objects) == 1, "LFS object missing or duplicated")
    require(len(item.attachments) == 2, "expected issue and comment attachments")
    checks = [
        f"{sha(item.asset)}  release.txt",
        f"{sha(item.lfs)}  target/{objects[0]}",
        *(
            f"{sha(body)}  target/blobs/{key}"
            for key, (_, body) in item.attachments.items()
        ),
    ]
    (work / "original").write_text(item.original)
    (work / "expected.sha").write_text("\n".join(checks) + "\n")
    (work / "manifest.sha").write_text(manifest)
    return item, manifest


def check_output(work, item):
    with tarfile.open(work / "output.tar") as contents:

        def read(name):
            entry = contents.getmember(name + ".json")
            require(entry.isfile() and entry.size < 1024 * 1024, "unexpected result")
            return json.load(contents.extractfile(entry))

        repo = read("repo")
        require(repo["id"] == item.repo and repo["branch"] == "main", "repository")
        stats = read("stats")
        require(
            stats["version"] == VERSION and stats["schema_version"] == 35, "version"
        )
        require(stats["epoch"] != item.cursor["epoch"], "epoch did not rotate")
        for branch, oid in (("main", item.oid), ("topic", item.tip)):
            history = read(branch)
            require(history["oid"] == oid and oid in history["data"], branch + " tip")
        require(
            any(
                hit["path"] == "file.txt" and "upgrade_marker_line" in hit["snippet"]
                for hit in read("search")["hits"]
            ),
            "rebuilt search",
        )
        issue = read("issue")
        require(issue["item"]["title"] == "upgrade issue", "issue")
        require(len(issue["comments"]) == 1, "comment count")
        comment = issue["comments"][0]
        require(
            comment["id"] == item.comment and comment["body"] == "upgrade comment",
            "comment",
        )
        for parent, ref in ((issue["item"], 0), (comment, item.comment)):
            expected = [
                key for key, (owner, _) in item.attachments.items() if owner == ref
            ]
            require(
                len(expected) == 1
                and [a["id"] for a in parent["attachments"]] == expected,
                "attachment binding",
            )
        for name, role in (("before", 3), ("after", 1)):
            require(
                [x["role"] for x in read(name) if x["login"] == "bob"] == [role],
                name + " grant",
            )


def restore(work, arch, image, digest):
    identity = (
        subprocess.check_output(
            [
                "docker",
                "image",
                "inspect",
                "-f",
                "{{.Id}} {{.Os}}/{{.Architecture}}",
                image,
            ],
            text=True,
            timeout=30,
        )
        .strip()
        .split()
    )
    target = "linux/" + arch
    require(
        len(identity) == 2
        and re.fullmatch(r"sha256:[0-9a-f]{64}", identity[0])
        and identity[1] == target,
        "image architecture mismatch",
    )
    (work / "binary.sha").write_text(digest)
    (work / "recovery").write_text(secrets.token_hex(32))
    with tarfile.open(work / "input.tar", "w") as archive:
        for file in (
            "original",
            "recovery",
            "expected.sha",
            "manifest.sha",
            "binary.sha",
            "snapshot",
        ):
            archive.add(work / file, arcname=file)
    cidfile = work / (arch + ".cid")
    command = [
        "docker",
        "run",
        "--platform",
        target,
        "--pull=never",
        "--rm",
        "--network",
        "none",
        "--cidfile",
        str(cidfile),
        "-i",
        "--entrypoint",
        "sh",
        identity[0],
        "-c",
        RESTORE,
    ]
    try:
        with (work / "input.tar").open("rb") as inp, (work / "output.tar").open(
            "wb"
        ) as out:
            result = subprocess.run(
                command, stdin=inp, stdout=out, stderr=subprocess.DEVNULL, timeout=120
            )
        require(result.returncode == 0, f"{target} restore exit {result.returncode}")
    except subprocess.TimeoutExpired:
        raise RuntimeError(f"{target} restore timeout") from None
    finally:
        if cidfile.is_file():
            cid = cidfile.read_text().strip()
            require(re.fullmatch(r"[a-f0-9]{64}", cid), "invalid container id")
            subprocess.run(["docker", "rm", "-f", cid], capture_output=True, timeout=30)
    return identity[0]


def main():
    parser = argparse.ArgumentParser(
        description="在两个 Linux 架构上恢复宿主生成的同一份 SQLite 快照"
    )
    for name in ("legacy", "bin", "dist", "output"):
        parser.add_argument("--" + name, required=True, type=Path)
    parser.add_argument("--arm64-image", required=True)
    parser.add_argument("--amd64-image", required=True)
    args = parser.parse_args()
    require(not args.output.exists(), "refusing to overwrite report")
    old = args.legacy.resolve() / "bin33"
    UPGRADE["check_legacy"](old, 33)
    candidate = args.bin.resolve()
    source_digest = sha((candidate / "opengit").read_bytes())
    reports = []
    with tempfile.TemporaryDirectory(prefix="og-cross-", dir="/tmp") as folder:
        work = Path(folder)
        item, manifest = prepare(work, old, candidate)
        for arch, cpu, image in (
            ("arm64", "aarch64", args.arm64_image),
            ("amd64", "x86_64", args.amd64_image),
        ):
            binary = (
                args.dist / f"opengit-{VERSION}-{cpu}-unknown-linux-gnu/bin/opengit"
            )
            digest = sha(binary.read_bytes())
            started = time.monotonic()
            ident = restore(work, arch, image, digest)
            check_output(work, item)
            reports.append(
                dict(
                    source=f"{platform.system()}-{platform.machine()}",
                    sourceSha256=source_digest,
                    legacySchema=33,
                    restoredSchema=35,
                    target="linux/" + arch,
                    image=ident,
                    targetSha256=digest,
                    manifestSha256=manifest,
                    seconds=round(time.monotonic() - started, 3),
                    main=item.oid,
                    topic=item.tip,
                    checks=[
                        "local-only",
                        "non-loopback-blocked",
                        "epoch-rotated",
                        "old-token-rejected",
                        "recovery-rotated",
                        "role-downgrade",
                        "issue",
                        "comment",
                        "two-attachments",
                        "lfs",
                        "release-download",
                        "search-rebuild",
                        "verify",
                    ],
                    status="passed",
                )
            )
            print(arch, "passed", flush=True)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x") as out:
        json.dump(reports, out, indent=2)
        out.write("\n")


if __name__ == "__main__":
    main()
