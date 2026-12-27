/**
 * [INPUT]: 真实管理投影契约的 int64/uint64 边界、监控采样和显示函数。
 * [OUTPUT]: 精确计数、脱敏字段和无虚构采样及兼容状态的单元回归。
 * [POS]: 纯投影测试，真实鉴权与上游数据由 admin-live 套件另外验证。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { expect, test } from "@playwright/test";
import { projectAdminHealth, projectAdminOrganization, projectAdminProject } from "../lib/admin/data";
import { adminBytes, adminCount, adminEventTime, adminLatency } from "../components/admin/format";

test("preserves large administrator counters and exposes only selected health fields", () => {
  const value = projectAdminHealth({ version: "1.7.2", ready: true, database: "postgres", users: "9007199254740993", bytes: "9223372036854775807", epoch: "private", sqlite: "internal" }, {
    requests: "18446744073709551615", errors: "9007199254740993", sampledUnixNano: "1797760000123456789", freeBytes: "18446744073709551615", lastVerify: { issues: [{ detail: "private path" }] },
  });
  expect(value.users).toBe("9007199254740993");
  expect(value.requests).toBe("18446744073709551615");
  expect(value.sampledAt).toBe(new Date(1797760000123).toISOString());
  expect(Object.keys(value).sort()).toEqual(["activeStreams", "compatible", "database", "errors", "events", "freeBytes", "p95LatencyMicros", "ready", "repositories", "requests", "sampledAt", "schemaVersion", "storedBytes", "uptimeSeconds", "users", "version"].sort());
  expect(JSON.stringify(value)).not.toContain("private");
  expect(adminCount(value.users)).toBe("9,007,199,254,740,993");
  expect(adminBytes("1024")).toBe("1.0 KiB");
  expect(adminLatency("1234567")).toBe("1234.567 ms");
  expect(adminEventTime("9223372036854775807")).toContain("Unix seconds");
});

test("rejects malformed counters and leaves absent upstream samples unknown", () => {
  const previous = process.env.OPENGIT_COMPATIBLE_VERSION;
  try {
    delete process.env.OPENGIT_COMPATIBLE_VERSION;
    expect(projectAdminHealth({}, {})).toMatchObject({ sampledAt: null, compatible: null });
    process.env.OPENGIT_COMPATIBLE_VERSION = "1.7.2";
    expect(projectAdminHealth({ version: "1.7.2" }, {}).compatible).toBe(true);
    expect(projectAdminHealth({ version: "old" }, {}).compatible).toBe(false);
    for (const users of ["-1", "1.5", "1e3", "18446744073709551616", "01"]) expect(() => projectAdminHealth({ users }, {})).toThrow("Invalid OpenGit counter");
  } finally {
    if (previous === undefined) delete process.env.OPENGIT_COMPATIBLE_VERSION;
    else process.env.OPENGIT_COMPATIBLE_VERSION = previous;
  }
});

test("projects admin organization and project summaries without exposing raw fields", () => {
  const organization = projectAdminOrganization({
    organization: { name: "studio", description: "Tools", avatar_seed: "seed" },
    owner: "alice", members: "3", repositories: "2", projects: "1", internal_path: "/private",
  });
  expect(organization).toEqual({ name: "studio", description: "Tools", avatarSeed: "seed", owner: "alice", members: "3", repositories: "2", projects: "1" });
  expect(JSON.stringify(organization)).not.toContain("private");
  const project = projectAdminProject({ id: "p1", owner: "studio", name: "roadmap", description: "Ship", closed: false, version: "2", updated: "12", cursor: "9", secret: "hidden" });
  expect(project).toEqual({ id: "p1", owner: "studio", name: "roadmap", description: "Ship", closed: false, version: "2", updated: "12", cursor: "9" });
  expect(() => projectAdminProject({ id: "p1", version: "9223372036854775808" })).toThrow("Invalid Admin count");
});
