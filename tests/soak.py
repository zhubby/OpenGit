#!/usr/bin/env python3
# [INPUT]: 本机 release 程序、临时 SQLite 或 PostgreSQL、持续与排空时长。
# [OUTPUT]: 每分钟资源、确认写入、事件重播、附件摘要、重启回读与清理记录。
# [POS]: 复用性能脚本的临时服务与绑定，单独验证持续混合负载，不计入延迟对照。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
import argparse
import hashlib
import json
import os
import tempfile
import time
from pathlib import Path

from performance import ROOT, bindings, database, require, run, server


def exercise(args, work, config, sql, stub, msg, report):
    binary = args.bin.resolve()
    samples = report["samples"]
    expected = {}
    assets = {}
    with server(work, binary, args.engine, config, stub) as service:
        client, host, secret, proc = service
        token = client.Activate(
            msg("Signup", login="alice", email="alice@example.com", secret=secret),
            timeout=20,
        ).token
        auth = (("authorization", "Bearer " + token),)

        def call(method, request):
            return getattr(client, method)(request, metadata=auth, timeout=30)

        repo = call("CreateRepository", msg("NewRepo", name="soak")).id
        env = dict(
            PATH=str(binary) + os.pathsep + os.environ["PATH"],
            GIT_CONFIG_GLOBAL="/dev/null",
            GIT_CONFIG_NOSYSTEM="1",
            GIT_TERMINAL_PROMPT="0",
            OPENGIT_TOKEN=token,
            OPENGIT_HOST=host,
            OPENGIT_PLAINTEXT="1",
        )

        def git(*argv):
            return run(
                "git",
                "-c",
                "user.name=Alice",
                "-c",
                "user.email=alice@example.com",
                *argv,
                cwd=work,
                env=env,
            )

        git("init", "-q", "-b", "main", "source")
        url = f"opengit://{host}/alice/soak"
        start = time.monotonic()
        deadline = start + args.seconds
        step = 0
        cursor = 0
        epoch = ""
        snapshot_due = start
        counts = report["counts"]

        def sample(phase):
            metrics = call("GetMonitoring", msg("Empty"))
            rows = sql(
                "SELECT count(*) FROM platform_tasks WHERE state IN ('queued','running')"
            )
            connections = (
                int(
                    sql(
                        "SELECT count(*) FROM pg_stat_activity WHERE datname="
                        "current_database() AND pid<>pg_backend_pid()"
                    )[0]
                )
                if args.engine == "postgres"
                else sum(Path(f.path).name == "meta.db" for f in proc.open_files())
            )
            samples.append(
                dict(
                    phase=phase,
                    elapsed=round(time.monotonic() - start, 2),
                    rss=proc.memory_info().rss,
                    fds=proc.num_fds(),
                    connections=connections,
                    disk_kib=int(run("du", "-sk", work / "data").split()[0]),
                    tmp_kib=int(run("du", "-sk", work / "data/tmp").split()[0])
                    if (work / "data/tmp").is_dir()
                    else 0,
                    streams=metrics.active_streams,
                    queue=int(rows[0]),
                    issues=len(expected),
                )
            )
            args.output.write_text(json.dumps(report, indent=2) + "\n")
            print(args.engine, samples[-1], flush=True)

        while time.monotonic() < deadline or step == 0:
            tick = time.monotonic()
            if step % 12 == 0:
                source = work / "source" / "probe.txt"
                source.write_text(f"soak_marker {step}\n")
                git("-C", "source", "add", ".")
                git("-C", "source", "commit", "-qm", f"probe {step}")
                git("-C", "source", "push", "-q", url, "main")
                oid = git("-C", "source", "rev-parse", "HEAD")
                if step == 0:
                    git("clone", "-q", url, "reader")
                else:
                    git("-C", "reader", "fetch", "-q")
                require(
                    git("-C", "reader", "rev-parse", "origin/main") == oid, "Git HEAD"
                )
                counts["pushes"] += 1
                for _ in range(150):
                    index = call(
                        "GetSearchIndexStatus", msg("SearchIndexQuery", repo=repo)
                    ).indexes[0]
                    if index.state == "ready" and index.revision == oid:
                        break
                    time.sleep(0.2)
                found = call(
                    "SearchResources",
                    msg(
                        "SearchResourcesRequest",
                        repos=[repo],
                        kinds=["code"],
                        query="soak_marker",
                    ),
                )
                require(
                    len(found.results) == 1 and found.results[0].path == "probe.txt",
                    "search result",
                )
                counts["searches"] += 1
            title = f"soak {step}"
            issue = call("CreateIssue", msg("NewItem", repo=repo, title=title))
            require(issue.number == step + 1 and issue.title == title, "write sequence")
            expected[issue.number] = title
            if step % 6 == 0:
                body = hashlib.sha256(title.encode()).digest() * 1024
                upload = msg(
                    "IssueAttachmentUpload", repo=repo, name="soak.bin", size=len(body)
                )
                asset = call(
                    "UploadIssueAttachment",
                    iter(
                        [
                            msg("IssueAttachmentChunk", meta=upload),
                            msg("IssueAttachmentChunk", data=body),
                        ]
                    ),
                )
                call(
                    "BindIssueAttachments",
                    msg(
                        "IssueAttachmentBinding",
                        repo=repo,
                        number=issue.number,
                        ids=[asset.id],
                    ),
                )
                require(asset.sha256 == hashlib.sha256(body).hexdigest(), "upload")
                key = msg("IssueAttachmentKey", repo=repo, id=asset.id)
                require(
                    b"".join(f.data for f in call("DownloadIssueAttachment", key))
                    == body,
                    "download",
                )
                assets[asset.id] = asset.sha256
            history = call(
                "ListEvents",
                msg("EventQuery", repo=repo, after=cursor, epoch=epoch, limit=200),
            )
            require(history.epoch and (not epoch or epoch == history.epoch), "epoch")
            epoch = history.epoch
            require(0 < len(history.events) < 200, "unexpected event count")
            stream = call(
                "Subscribe", msg("EventQuery", repo=repo, after=cursor, epoch=epoch)
            )
            try:
                for event in history.events:
                    replay = next(stream)
                    require(
                        event.id > cursor
                        and replay.id == event.id
                        and replay.repo == repo,
                        "event order or replay",
                    )
                    counts["events"] += 1
                    cursor = event.id
            finally:
                stream.cancel()
            step += 1
            if time.monotonic() >= snapshot_due:
                sample("load")
                snapshot_due += 60
            time.sleep(max(0, min(deadline, tick + 5) - time.monotonic()))

        report.update(
            elapsed=time.monotonic() - start,
            epoch=epoch,
            last_event_id=cursor,
            issues=len(expected),
            attachments=len(assets),
            head=oid,
        )
        end = time.monotonic() + args.drain
        sample("stop")
        while time.monotonic() < end:
            time.sleep(max(0, min(60, end - time.monotonic())))
            sample("drain")
        require(
            samples[-1]["streams"] == samples[-1]["queue"] == 0, "resources not drained"
        )

    with server(work, binary, args.engine, config, stub) as service:
        client, host, _, _ = service
        env["OPENGIT_HOST"] = host
        latest = git("ls-remote", f"opengit://{host}/alice/soak", "refs/heads/main")
        require(latest.split()[0] == oid, "HEAD on restart")
        for number, title in expected.items():
            item = call("GetItem", msg("ItemKey", repo=repo, number=number))
            require(item.title == title and item.number == number, "restart readback")
        for aid, digest in assets.items():
            key = msg("IssueAttachmentKey", repo=repo, id=aid)
            data = b"".join(f.data for f in call("DownloadIssueAttachment", key))
            require(hashlib.sha256(data).hexdigest() == digest, "restart attachment")
        report.update(restart_checked=len(expected), attachments_checked=len(assets))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--bin", type=Path, default=ROOT / "target/release")
    parser.add_argument("--engine", choices=["sqlite", "postgres"], required=True)
    parser.add_argument("--seconds", type=int, default=7200)
    parser.add_argument("--drain", type=int, default=600)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    require(args.seconds > 0 and args.drain > 0, "positive durations")
    report = dict(
        engine=args.engine,
        status="running",
        seconds=args.seconds,
        drain=args.drain,
        binary=hashlib.sha256((args.bin / "opengit").read_bytes()).hexdigest(),
        counts=dict(events=0, searches=0, pushes=0),
        samples=[],
    )
    with tempfile.TemporaryDirectory(prefix="og-soak-", dir="/tmp") as tmp:
        work = Path(tmp)
        stub, msg = bindings(work)
        with database(work, args.engine) as (config, sql):
            exercise(args, work, config, sql, stub, msg, report)
    report.update(status="passed", cleanup=True)
    args.output.write_text(json.dumps(report, indent=2) + "\n")


if __name__ == "__main__":
    main()
