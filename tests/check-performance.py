#!/usr/bin/env python3
# [INPUT]: 同一限频模式下两种数据库分别交替测得的五对独立回环报告
# [OUTPUT]: 微秒计的各轮中位数、范围和非零退出的退化门禁
# [POS]: 发布前离线检查，缺失样本、无效回读或混用构建时直接失败
# [PROTOCOL]: Update this header on change, then check AGENTS.md
import argparse
import json
import math
from pathlib import Path
import statistics

GIT = {"clone", "push", "fetch"}
OPERATIONS = GIT | {
    "GetItem",
    "ListItems",
    "ListCommentPage",
    "ListNotifications",
    "SearchResources",
    "tree",
    "file",
    "log",
    "raw",
    "archive",
    "upload",
    "download",
}


def require(condition, why):
    if not condition:
        raise ValueError(why)


def comparison(directory, *, default_rate=False):
    machines, runs = set(), set()
    builds = {"base": set(), "candidate": set()}
    output = {}
    for engine in ("sqlite", "postgres"):
        groups = {}
        for side, hashes in builds.items():
            groups[side] = []
            for i in range(1, 6):
                path = directory / f"{engine}-{side}-{i}.json"
                report = json.loads(path.read_text())
                # 1.18.3 的存档来自固定关闭限频的脚本。
                require(
                    report.get("rate_limit", "disabled")
                    == ("default" if default_rate else "disabled"),
                    f"限频模式不符 {path}",
                )
                require(report["engine"] == engine and report["errors"] == 0, path)
                require(report["run_id"] not in runs, f"重复报告 {path}")
                runs.add(report["run_id"])
                hashes.add(report["binary"])
                machines.add(tuple(report["system"]))
                require(report["resources"][-1]["queue"] == 0, path)
                require(set(report["samples_us"]) == OPERATIONS, path)
                for name, samples in report["samples_us"].items():
                    require(len(samples) == (5 if name in GIT else 30), (path, name))
                    require(
                        all(type(x) is int and x > 0 for x in samples), (path, name)
                    )
                    for p in [50, 95, 99]:
                        value = sorted(samples)[math.ceil(p * len(samples) / 100) - 1]
                        require(
                            value == report["timings_us"][name][f"p{p}"], (path, name)
                        )
                groups[side].append(report)
        for name in sorted(OPERATIONS):
            row = {}
            for side, reports in groups.items():
                values = [r["timings_us"][name] for r in reports]
                row[side] = {
                    p: statistics.median(r[p] for r in values)
                    for p in ("p50", "p95", "p99")
                }
                p95s = [r["p95"] for r in values]
                row[side]["p95_range"] = [min(p95s), max(p95s)]
            baseline = row["base"]["p95"]
            row["limit_us"] = baseline + max(5000, math.ceil(baseline * 0.30))
            row["passed"] = row["candidate"]["p95"] <= row["limit_us"]
            output[f"{engine}/{name}"] = row
    require(len(machines) == 1, "系统、架构或 Git 版本不同")
    require(all(len(group) == 1 for group in builds.values()), "同侧混用了多个构建")
    return output


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path)
    parser.add_argument(
        "--default-rate", action="store_true", help="只接受默认限频报告"
    )
    args = parser.parse_args()
    rows = comparison(args.directory, default_rate=args.default_rate)
    print(json.dumps(rows, indent=2))
    failures = [key for key, row in rows.items() if not row["passed"]]
    if failures:
        raise SystemExit("p95 超出预算 " + ", ".join(failures))


if __name__ == "__main__":
    main()
