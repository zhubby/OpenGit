/**
 * [INPUT]: 临时 SQLite 库、随机测试凭证、两名用户和人工快照。
 * [OUTPUT]: 站点规范化、密文绑定、重复请求、过期租约与取消恢复回归。
 * [POS]: 无网络访问，测试进程使用独立的临时目录。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { actionJob, admit, createJob, jobById, recover, renew, report, save, snapshotMs, type Snapshot } from "../lib/imports/jobs";
import { credentials, database, randomId, removeCredential, saveCredential, sourceToken } from "../lib/imports/storage";
import { parseSource } from "../lib/imports/source";

let root: string;
const old = { db: process.env.WEB_IMPORT_DB, key: process.env.WEB_CREDENTIAL_KEY };
const instance = "https://github.com";
const input = { owner: "alice", source: instance + "/acme/demo.git", instance, name: "demo", history: false, branch: "", credentialId: "" };
const snapshot: Snapshot = {
  digest: "0".repeat(64), branch: "trunk", objects: 8, bytes: "1450", submodules: 0, branches: 2, notes: 0, tags: 1,
  lfs: [{ oid: "a".repeat(64), size: "9007199254740993" }, { oid: "b".repeat(64), size: "2" }],
};
test.beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "opengit-import-test-"));
  process.env.WEB_IMPORT_DB = join(root, "db");
  process.env.WEB_CREDENTIAL_KEY = randomBytes(32).toString("base64");
});
test.afterAll(() => {
  database().close();
  if (old.db === undefined) delete process.env.WEB_IMPORT_DB; else process.env.WEB_IMPORT_DB = old.db;
  if (old.key === undefined) delete process.env.WEB_CREDENTIAL_KEY; else process.env.WEB_CREDENTIAL_KEY = old.key;
  rmSync(root, { recursive: true, force: true });
});

test("accepts only registered projects and separates nested GitLab instances", () => {
  const allow = [instance, "https://gl.test", "https://gl.test/base"];
  expect(parseSource(instance + "/Org/Demo.git/", allow)).toEqual({ source: instance + "/Org/Demo.git", instance, name: "demo" });
  expect(parseSource("https://gl.test/base/g/s/n", allow)?.instance).toBe("https://gl.test/base");
  for (const invalid of ["https://token@github.com/org/demo", "https://github.com.evil.test/a/b", "http://github.com/a/b",
    instance + "/a/b/tree", instance + "/org/../x/demo", instance + "/org/a%2Fb", instance + "/org/demo?token=hint",
    "https://gl.test/base/g/-/issues", "https://gl.test/base/solo"]) expect(parseSource(invalid, allow)).toBeNull();
});

test("encrypts tokens, binds account and metadata, and rejects stale rotations", () => {
  const id = randomId();
  const secret = randomBytes(48).toString("hex");
  const value = { id, label: "read only", instance, version: 0 };
  expect(saveCredential("alice", value, secret)).toBe(true);
  const [saved] = credentials("alice");
  expect(Object.getPrototypeOf(saved)).toBe(Object.prototype);
  expect(saved).toEqual({ ...value, version: 1 });
  expect(credentials("bob")).toEqual([]);
  expect(sourceToken("alice", id, instance)).toBe(secret);
  expect(() => sourceToken("alice", id, "https://gitlab.com")).toThrow();
  expect(() => sourceToken("bob", id, instance)).toThrow();
  for (const file of readdirSync(root)) expect(readFileSync(join(root, file)).includes(secret)).toBeFalsy();
  database().prepare("UPDATE source_tokens SET label=? WHERE id=?").run("changed", id);
  expect(() => sourceToken("alice", id, instance)).toThrow();
  database().prepare("UPDATE source_tokens SET label=? WHERE id=?").run(value.label, id);
  expect(saveCredential("alice", saved, "replacement")).toBe(true);
  expect(saveCredential("alice", saved, secret)).toBe(false);
  expect(sourceToken("alice", id, instance)).toBe("replacement");
  expect(removeCredential("bob", id, 2)).toBe(false);
  expect(removeCredential("alice", id, 1)).toBe(false);
  expect(removeCredential("alice", id, 2)).toBe(true);
  expect(() => sourceToken("alice", id, instance)).toThrow();
});

test("binds confirmation to the snapshot and protects jobs from cancellation races", () => {
  const { job } = createJob("alice", input, "0", "first");
  expect(() => jobById("bob", job.id)).toThrow("missing");
  expect(createJob("alice", input, "0", "first").start).toBe(false);
  expect(() => createJob("alice", { ...input, name: "other" }, "0", "first")).toThrow("stale");
  expect(() => createJob("alice", input, "0", "second")).toThrow("busy");
  save("alice", job, { snapshot, state: "ready", checkedAt: Date.now() }, false);
  expect(() => actionJob("alice", job.id, "confirm", job.version, "changed", "second")).toThrow("stale");
  const started = actionJob("alice", job.id, "confirm", job.version, snapshot.digest, "second");
  expect(started.start).toBe(true);
  expect(actionJob("alice", job.id, "confirm", job.version, snapshot.digest, "second").start).toBe(false);
  save("alice", started.job, { state: "publishing", repoId: randomId(), grantId: randomId(), creatorHash: "private" }, true);
  const visible = report(started.job);
  for (const field of ["grantId", "creatorHash", "credentialId"]) expect(visible).not.toHaveProperty(field);
  expect(visible.snapshot?.lfsBytes).toBe("9007199254740995");
  const cancelled = actionJob("alice", job.id, "cancel", started.job.version, "", "cancel").job;
  expect(cancelled.state).toBe("unknown");
  expect(renew("alice", started.job)).toBe(false);
  expect(() => save("alice", started.job, { state: "done" }, false)).toThrow("stale");
  const retry = actionJob("alice", job.id, "retry", cancelled.version, "", "retry").job;
  expect(retry.state).toBe("verifying");
  database().prepare("UPDATE imports SET lease=1 WHERE id=?").run(job.id);
  recover("alice");
  expect(jobById("alice", job.id).state).toBe("unknown");
});

test("expires stale previews and resumes failed history without repeating Git", () => {
  const { job } = createJob("carol", input, "0", "start");
  save("carol", job, { state: "ready", snapshot, checkedAt: Date.now() - snapshotMs - 1 }, false);
  expect(() => actionJob("carol", job.id, "confirm", job.version, snapshot.digest, "confirm")).toThrow("stale");
  database().prepare("UPDATE imports SET updated=? WHERE id=?").run(Date.now() - snapshotMs - 1, job.id);
  recover("carol");
  const expired = jobById("carol", job.id);
  expect(expired.error).toBe("expired");
  save("carol", expired, { history: true, cursor: "page-2", gitVerified: true, repoId: randomId(), state: "failed" }, false);
  const history = actionJob("carol", job.id, "retry", expired.version, "", "resume").job;
  expect(history.state).toBe("history");
  expect(history.cursor).toBe("page-2");
  expect(report(history)).not.toHaveProperty("cursor");
  save("carol", history, { state: "done" }, false);
});

test("admits distinct users in order and drops cancelled waiters", () => {
  const [a, b, c, d] = ["one", "two", "three", "four"].map(user => createJob(user, input, "0", "start").job);
  expect([a.state,b.state,c.state,d.state]).toEqual(["checking","checking","queued","queued"]);
  expect(admit("three", c)).toBe(false);
  save("one", a, { state: "failed" }, false);
  expect(admit("four", d)).toBe(false);
  expect(admit("three", c)).toBe(true);
  expect(c.state).toBe("checking");
  expect(actionJob("four", d.id, "cancel", d.version, "", "cancel").job.state).toBe("cancelled");
  save("two", b, { state: "failed" }, false);
  expect(admit("four", d)).toBe(false);
  save("three", c, { state: "failed" }, false);
});
