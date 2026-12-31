#!/usr/bin/env python3
# [INPUT]: 双库 Core 混合负载报告与同版 Web 的两份 Chromium SSE 长测报告。
# [OUTPUT]: 各库运行时长、回读数量、资源峰值与排空结果，缺少完整证据时非零退出。
# [POS]: 仅离线核对正式长测，拒绝中断、短跑和跨构建拼接的结果。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
import argparse
import json
import math
from pathlib import Path
import re


def require(condition, message):
    if not condition:
        raise ValueError(message)


def finished(report):
    require(
        report["status"] == "passed" and report["cleanup"] is True, "未完成或未清理"
    )


def check_core(report):
    finished(report)
    require(report["elapsed"] >= report["seconds"] >= 7200, "混合负载不足两小时")
    samples = report["samples"]
    stop = next((i for i, row in enumerate(samples) if row["phase"] == "stop"), None)
    require(stop is not None, "缺少停写采样")
    last = samples[-1]
    require(
        stop >= 120
        and all(row["phase"] == "load" for row in samples[:stop])
        and len(samples[stop + 1 :]) >= 10
        and all(row["phase"] == "drain" for row in samples[stop + 1 :])
        and samples[stop]["elapsed"] >= 7200
        # 排空计时始于采集 stop 前，elapsed 字段按 0.01 秒取整。
        and last["elapsed"] + 0.01 >= report["elapsed"] + report["drain"]
        and report["drain"] >= 600,
        "缺少完整的负载或排空记录",
    )
    require(
        all(
            0 < b["elapsed"] - a["elapsed"] < 120 and a["issues"] <= b["issues"]
            for a, b in zip(samples, samples[1:])
        ),
        "采样顺序错误",
    )
    issues = report["issues"]
    counts = report["counts"]
    require(
        issues == report["restart_checked"] == last["issues"] == samples[stop]["issues"]
        and issues > 0
        and report["attachments"] == report["attachments_checked"] == (issues + 5) // 6
        and counts["pushes"] == counts["searches"] == (issues + 11) // 12
        and report["last_event_id"] >= counts["events"] >= issues
        and report["epoch"]
        and re.fullmatch("[a-f0-9]{40}", report["head"]),
        "已确认写入或重启回读不完整",
    )
    require(last["streams"] == last["queue"] == 0, "流或任务未释放")
    resources = {}
    for key in ("rss", "fds", "connections", "disk_kib", "tmp_kib", "streams", "queue"):
        values = [row[key] for row in samples]
        require(all(type(v) is int and v >= 0 for v in values), key)
        resources[key] = dict(first=values[0], peak=max(values), end=values[-1])
    return dict(
        seconds=report["elapsed"],
        drainedAt=last["elapsed"],
        issues=issues,
        attachments=report["attachments"],
        counts=counts,
        resources=resources,
    )


def check_sse(report):
    finished(report)
    require(
        report["tls"] is True
        and report["secureCookies"] is True
        and report["tokenRevoked"] is True
        and report["tokensRevoked"] > 0
        and report["probes"]["ready"] is True
        and report["probes"]["live"] is True,
        "HTTPS、探针或令牌回收异常",
    )
    soak = report["sseSoak"]
    rows = soak["rounds"]
    elapsed = cursor = 0
    for row in rows:
        delivery = row["deliveryMs"]
        require(
            0 < row["elapsedMs"] - elapsed < 120_000
            and int(row["after"]) >= cursor + 7
            and len(delivery) == 6
            and all(
                math.isfinite(ms) and ms > 0 for ms in [*delivery, row["replayMs"]]
            ),
            "SSE 轮次、送达或重播记录异常",
        )
        elapsed, cursor = row["elapsedMs"], int(row["after"])
    require(
        soak["elapsedMs"] >= elapsed >= 7_200_000
        and soak["epoch"]
        and int(soak["lastEventId"]) == cursor
        and soak["eventsVerified"] == len(rows) * 7
        and soak["activeStreamsAfterCancel"] == 0,
        "SSE 长测时长、游标或流回收异常",
    )
    return dict(
        seconds=soak["elapsedMs"] / 1000,
        rounds=len(rows),
        live=len(rows) * 6,
        replay=len(rows),
        lastEventId=cursor,
    )


def check(directory):
    result = {}
    builds = set()
    for engine in ("sqlite", "postgres"):
        core = json.loads((directory / f"soak-{engine}.json").read_text())
        sse = json.loads((directory / f"sse-{engine}.json").read_text())
        require(core["engine"] == sse["database"] == engine, "数据库不符")
        build = sse["artifacts"]
        require(
            re.fullmatch("[a-f0-9]{64}", core["binary"])
            and core["binary"] == build["coreSha256"]
            and build["webBuildId"],
            "构建标识不符",
        )
        builds.add((core["binary"], build["webBuildId"]))
        result[engine] = dict(core=check_core(core), sse=check_sse(sse))
    require(len(builds) == 1, "双库使用了不同构建")
    return dict(artifacts=build, engines=result)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="核对双库两小时长测报告")
    parser.add_argument("directory", type=Path)
    try:
        print(json.dumps(check(parser.parse_args().directory), indent=2))
    except (KeyError, TypeError, ValueError, OSError) as error:
        parser.error(f"长测证据不完整或无效 {error}")
