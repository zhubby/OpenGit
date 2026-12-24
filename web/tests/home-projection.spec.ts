/**
 * [INPUT]: 主页统计和布局投影的边界值。
 * [OUTPUT]: 大整数可保留，非法区块和超大数组被拒绝。
 * [POS]: P2-2/P2-3 纯投影回归，真实 TLS 与账号隔离由 live 套件覆盖。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { projectHomeStats } from "../lib/home-stats";
import { homeLayoutInput, projectHomeLayout } from "../lib/account/home-layout";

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

test("rejects malformed home statistics and arbitrary layout blocks", () => {
  expect(() => projectHomeStats({ windowDays: "01", bucketDays: "1", timezone: "UTC" })).toThrow();
  expect(homeLayoutInput({ version: "1", blocks: ["welcome", "unknown"] })).toBeNull();
  expect(homeLayoutInput({ version: "1", blocks: ["welcome", "pending", "recent-repositories", "my-work", "open-merge-requests", "activity", "stats"] })).not.toBeNull();
  expect(() => projectHomeLayout({ version: "1", blocks: ["welcome", "pending", "recent-repositories", "my-work", "open-merge-requests", "activity", "activity"] })).toThrow();
});
