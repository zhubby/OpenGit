/**
 * [INPUT]: 主页统计的计数和采样标志。
 * [OUTPUT]: 验证大整数与采样标志，拒绝非法查询。
 * [POS]: 主页服务端统计投影回归。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { projectHomeStats } from "../lib/home-stats";

test("projects home statistics without losing int64 values", () => {
  const stats = projectHomeStats({
    from: "1", to: "9223372036854775807", windowDays: "90", bucketDays: "1", timezone: "UTC", branchScope: "default",
    eventTypes: ["commit"], commitTrend: [{ start: "1", end: "2", commits: "9223372036854775807" }],
    languages: [{ language: "Rust", files: "9223372036854775807" }], totalContributions: "9223372036854775807",
    repositories: "3", openIssues: "2", openMergeRequests: "1", sampled: true, truncated: false,
    visibilityVersion: "v1", languageFilter: "",
  });
  expect(stats.totalContributions).toBe("9223372036854775807");
  expect(stats.commitTrend[0].commits).toBe("9223372036854775807");
  expect(stats.sampled).toBe(true);
});

test("rejects malformed home statistics", () => {
  expect(() => projectHomeStats({ windowDays: "01", bucketDays: "1", timezone: "UTC" })).toThrow();
});
