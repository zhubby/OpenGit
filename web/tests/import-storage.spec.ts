/**
 * [INPUT]: 临时新旧 SQLite 凭证记录、随机测试令牌和人工快照。
 * [OUTPUT]: 四类平台、GitLab HTTP 直连、凭证隔离、密文绑定、旧记录兼容、排队与预检名额、过期租约、取消和恢复、本人终态通知及分页已读回归。
 * [POS]: 无网络访问，测试进程使用独立的临时目录。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { status } from "@grpc/grpc-js";
import { createSession, closeSessionStoreForTests } from "../lib/auth/session";
import { OpenGitGrpcError } from "../lib/opengit/grpc";
import { expect, test } from "@playwright/test";
import { createCipheriv, createHmac, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { actionJob, admit, createJob, platformTaskId, failQueued, jobById, queuedJobs, recover, renew, report, reports, save, snapshotMs, type Snapshot } from "../lib/imports/jobs";
import { account, atomic, credentials, database, importNotices, markImportRead, randomId, removeAccountImports, removeCredential, saveCredential, sourceToken } from "../lib/imports/storage";
import { credentialErrors, instanceRoot, parseSource, sameInstance } from "../lib/imports/source";
import { instances } from "../lib/imports/instances";
import { dispatch, recoverImports } from "../lib/imports/scheduler";
import type { Access } from "../lib/imports/access";

let root: string;
const old = { db: process.env.WEB_IMPORT_DB, key: process.env.WEB_CREDENTIAL_KEY };
const instance = "https://github.com";
const github = { instance, provider: "github" } as const;
const privateUrl = "https://git.test/base";
const selfManaged = { instance: privateUrl, provider: "gitlab-self-managed" } as const;
const enterprise = { instance: privateUrl, provider: "ghes" } as const;
const originalToken = randomBytes(32).toString("hex");
const input = { owner: "alice", source: instance + "/acme/demo.git", ...github, name: "demo", history: false, branch: "", credentialId: "" };
const snapshot: Snapshot = {
  digest: "0".repeat(64), branch: "trunk", objects: 8, bytes: "1450", submodules: 0, branches: 2, notes: 0, tags: 1,
  lfs: [{ oid: "a".repeat(64), size: "9007199254740993" }, { oid: "b".repeat(64), size: "2" }],
};
test.beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "opengit-import-test-"));
  process.env.WEB_IMPORT_DB = join(root, "db");
  const key = randomBytes(32);
  process.env.WEB_CREDENTIAL_KEY = key.toString("base64");
  // 按升级前的表结构和绑定字段准备密文，启动时由生产代码追加平台列。
  const oldDB = new DatabaseSync(process.env.WEB_IMPORT_DB);
  try {
    oldDB.exec(`CREATE TABLE source_tokens(
      id TEXT PRIMARY KEY, account TEXT NOT NULL, instance TEXT NOT NULL, label TEXT NOT NULL,
      version INTEGER NOT NULL, secret BLOB NOT NULL, UNIQUE(account,instance,label))`);
    const iv = randomBytes(12);
    const id = randomId();
    const vault = createHmac("sha256", key).update("opengit/source-token/v1").digest();
    const cipher = createCipheriv("aes-256-gcm", vault, iv);
    cipher.setAAD(Buffer.from(JSON.stringify(["legacy", id, privateUrl, "original", 1])));
    const encrypted = Buffer.concat([cipher.update(originalToken), cipher.final()]);
    oldDB.prepare("INSERT INTO source_tokens VALUES(?,?,?,?,?,?)")
      .run(id, "legacy", privateUrl, "original", 1, Buffer.concat([iv, cipher.getAuthTag(), encrypted]));
    oldDB.exec(`CREATE TABLE imports(
      id TEXT PRIMARY KEY, account TEXT NOT NULL, request_key TEXT NOT NULL, digest TEXT NOT NULL,
      revision INTEGER NOT NULL, lease INTEGER NOT NULL, updated INTEGER NOT NULL, state TEXT NOT NULL,
      UNIQUE(account,request_key));`);
    oldDB.prepare("INSERT INTO imports VALUES(?,?,?,?,?,?,?,?)").run(
      "legacy-job", "legacy", "legacy-request", "old-digest", 1, 0, Date.now(), JSON.stringify({
        id: "legacy-job", instance: privateUrl, source: privateUrl + "/acme/demo.git", name: "demo",
        owner: "alice", branch: "", history: false, credentialId: id, version: 1, state: "queued",
        orgRole: "0", imported: 0, skipped: 0, excluded: 0, mappings: 0, attempts: 0,
      }),
    );
    oldDB.exec(`INSERT INTO imports SELECT 'legacy-done',account,'old-success',digest,revision,lease,updated,
      json_set(state,'$.id','legacy-done','$.state','done') FROM imports WHERE id='legacy-job'`);
    for (const state of ["failed", "unknown", "conflict", "cancelled"]) {
      oldDB.prepare(`INSERT INTO imports SELECT ?,account,?,digest,revision,lease,updated,
        json_set(state,'$.id',?,'$.state',?) FROM imports WHERE id='legacy-job'`)
        .run(state, "old-" + state, state, state);
    }
  } finally { oldDB.close(); }
});
test.afterAll(() => {
  database().close();
  if (old.db === undefined) delete process.env.WEB_IMPORT_DB; else process.env.WEB_IMPORT_DB = old.db;
  if (old.key === undefined) delete process.env.WEB_CREDENTIAL_KEY; else process.env.WEB_CREDENTIAL_KEY = old.key;
  rmSync(root, { recursive: true, force: true });
});

test("accepts only registered projects and selects the longest matching provider path", () => {
  const allow = instances([
    { instance: "https://gl.test", provider: "gitlab-self-managed" },
    { instance: "https://gl.test/base/", provider: "gitlab-self-managed" },
    { instance: "https://gl.test/base/ghes", provider: "ghes" },
    { instance: "https://ghes.test:8443", provider: "ghes" },
  ]);
  expect(parseSource(instance + "/Org/Demo.git/", allow)).toEqual({ source: instance + "/Org/Demo.git", ...github, name: "demo" });
  expect(parseSource("https://gitlab.com/g/s/n", allow)?.provider).toBe("gitlab");
  expect(parseSource("https://gl.test/base/g/s/n", allow)).toMatchObject({ provider: "gitlab-self-managed", instance: "https://gl.test/base" });
  expect(parseSource("https://gl.test/base/ghes/g/n", allow)?.provider).toBe("ghes");
  expect(parseSource("https://ghes.test:8443/g/n.git", allow)?.provider).toBe("ghes");
  for (const invalid of ["https://token@github.com/org/demo", "https://github.com.evil.test/a/b", "http://github.com/a/b",
    instance + "/a/b/tree", instance + "/org/../x/demo", instance + "/org/a%2Fb", instance + "/org/demo?token=hint",
    "https://gl.test/base/g/-/issues", "https://gl.test/base/solo", "https://ghes.test/g/n",
    "https://gl.test/base/ghes/g/s/n", "https://ghes.test:8443/g/n/tree"]) expect(parseSource(invalid, allow)).toBeNull();
});

test("normalizes equivalent instance addresses and rejects conflicting provider registrations", () => {
  expect(instances([{ instance: "https://GIT.test:443/base/", provider: "ghes" }, { instance: privateUrl, provider: "ghes" }])).toEqual([
    github, { instance: "https://gitlab.com", provider: "gitlab" }, enterprise,
  ]);
  expect(() => instances([{ instance: privateUrl, provider: "gitlab-self-managed" }, { instance: privateUrl + "/", provider: "ghes" }])).toThrow("Conflicting import providers");
  expect(instances([{ instance: "https://github.com/base", provider: "github" }])).toEqual([github, { instance: "https://gitlab.com", provider: "gitlab" }]);
});

test("legacy self-managed credentials survive migration and cannot be reassigned to GHES", () => {
  const [row] = credentials("legacy");
  expect(row).toMatchObject({ ...selfManaged, label: "original", version: 1 });
  expect(sourceToken("legacy", row.id, selfManaged)).toBe(originalToken);
  expect(() => sourceToken("legacy", row.id, enterprise)).toThrow();
  expect(saveCredential("legacy", { ...row, ...enterprise }, "wrong-platform")).toBe(false);
  expect(saveCredential("legacy", row, "replacement")).toBe(true);
  expect(sourceToken("legacy", row.id, selfManaged)).toBe("replacement");
  expect(database().prepare("SELECT provider FROM source_tokens WHERE id=?").get(row.id)?.provider).toBe(selfManaged.provider);
  database().prepare("UPDATE source_tokens SET provider=? WHERE id=?").run(enterprise.provider, row.id);
  expect(() => sourceToken("legacy", row.id, enterprise)).toThrow();
});

test("GHES credentials require an exact platform and instance match", () => {
  const row = { id: randomId(), label: "read-only", ...enterprise, version: 0 };
  const token = randomBytes(32).toString("hex");
  expect(saveCredential("owner", row, token)).toBe(true);
  expect(sourceToken("owner", row.id, enterprise)).toBe(token);
  expect(() => sourceToken("owner", row.id, selfManaged)).toThrow();
  expect(() => sourceToken("owner", row.id, { ...enterprise, instance: privateUrl + "/other" })).toThrow();
});

test("startup normalization persists the provider and canonical request digest", () => {
  expect(importNotices("legacy", true, "0", 10)).toEqual([]);
  expect(importNotices("legacy", false, "0", 10).map(item => item.state).sort()).toEqual(["failed", "unknown"]);
  const legacy = jobById("legacy", "legacy-job");
  expect(legacy.provider).toBe(selfManaged.provider);
  expect(database().prepare("SELECT json_extract(state,'$.provider') AS provider FROM imports WHERE id=?").get("legacy-job")?.provider)
    .toBe(selfManaged.provider);
  expect(database().prepare("SELECT digest FROM imports WHERE id=?").get("legacy-job")?.digest).toMatch(/^[a-f0-9]{64}$/);
});

test("new imports keep their provider in the persisted idempotency contract", () => {
  const data = { ...input, ...selfManaged, source: privateUrl + "/acme/demo.git" };
  const { job } = createJob("legacy", data, "0", "old-request");
  const [{ user, id }] = queuedJobs();
  const queued = jobById(user, id);
  expect(queued.provider).toBe(selfManaged.provider);
  expect(sameInstance(queued, parseSource(queued.source, instances([{ instance: privateUrl, provider: "ghes" }])))).toBe(false);
  expect(createJob("legacy", data, "0", "old-request").start).toBe(false);
  expect(() => createJob("legacy", { ...data, ...enterprise }, "0", "old-request")).toThrow("stale");
  actionJob("legacy", job.id, "cancel", job.version, "", "cancel-old");
});

test("encrypts tokens, binds account and metadata, and rejects stale rotations", () => {
  const id = randomId();
  const secret = randomBytes(48).toString("hex");
  const value = { id, label: "read only", ...github, version: 0 };
  expect(saveCredential("alice", value, secret)).toBe(true);
  const [saved] = credentials("alice");
  expect(Object.getPrototypeOf(saved)).toBe(Object.prototype);
  expect(saved).toEqual({ ...value, version: 1 });
  expect(credentials("bob")).toEqual([]);
  expect(sourceToken("alice", id, github)).toBe(secret);
  expect(() => sourceToken("alice", id, { instance: "https://gitlab.com", provider: "gitlab" })).toThrow();
  expect(() => sourceToken("bob", id, github)).toThrow();
  for (const file of readdirSync(root)) expect(readFileSync(join(root, file)).includes(secret)).toBeFalsy();
  database().prepare("UPDATE source_tokens SET label=? WHERE id=?").run("changed", id);
  expect(() => sourceToken("alice", id, github)).toThrow();
  database().prepare("UPDATE source_tokens SET label=? WHERE id=?").run(value.label, id);
  expect(saveCredential("alice", saved, "replacement")).toBe(true);
  expect(saveCredential("alice", saved, secret)).toBe(false);
  expect(sourceToken("alice", id, github)).toBe("replacement");
  expect(removeCredential("bob", id, 2)).toBe(false);
  expect(removeCredential("alice", id, 1)).toBe(false);
  expect(removeCredential("alice", id, 2)).toBe(true);
  expect(() => sourceToken("alice", id, github)).toThrow();
});

test("removes saved credentials, tasks and notices only for the deleted instance account", () => {
  const deleted = JSON.stringify(["one", "", "departed"]);
  const other = JSON.stringify(["two", "", "departed"]);
  for (const user of [deleted, other]) {
    const { job } = createJob(user, input, "0", "create");
    actionJob(user, job.id, "cancel", job.version, "", "cancel");
    for (const label of ["first", "second"]) {
      expect(saveCredential(user, { id: randomId(), label, ...github, version: 0 }, originalToken)).toBe(true);
    }
  }
  removeAccountImports(deleted);
  expect(credentials(deleted)).toHaveLength(0);
  expect(credentials(other)).toHaveLength(2);
  expect(reports(deleted)).toEqual([]);
  expect(importNotices(deleted, false, "0", 10)).toEqual([]);
  expect(importNotices(other, true, "0", 10)).toMatchObject([{ state: "cancelled" }]);
});

test("commits each import outcome with its task and notifies again only after retry", () => {
  const user = "inbox";
  const all = () => importNotices(user, false, "0", 10);
  const { job } = createJob(user, { ...input, credentialId: randomId() }, "0", "check");
  save(user, job, { state: "ready", snapshot, checkedAt: Date.now() }, false);
  expect(all()).toEqual([]);
  expect(() => atomic(() => {
    save(user, { ...job }, { state: "failed" }, false);
    expect(all()).toHaveLength(1);
    throw new Error("rollback");
  })).toThrow("rollback");
  expect(all()).toEqual([]);
  const started = actionJob(user, job.id, "confirm", job.version, snapshot.digest, "confirm").job;
  save(user, started, { state: "publishing", repoId: randomId(), creatorHash: "private" }, true);
  expect(all()).toEqual([]);
  database().prepare("UPDATE imports SET lease=1 WHERE id=?").run(job.id);
  recover();
  recover();
  const interrupted = jobById(user, job.id);
  expect(all()).toEqual([{
    id: expect.stringMatching(/^import:[1-9]\d*$/), job: job.id, state: "unknown", read: false,
    owner: input.owner, name: input.name, updated: interrupted.updated,
  }]);
  expect(() => save(user, started, { state: "done" }, false)).toThrow("stale");
  save(user, interrupted, { error: "interrupted" }, false);
  const retry = actionJob(user, job.id, "retry", interrupted.version, "", "retry").job;
  save(user, retry, { state: "done" }, false);
  expect(all().map(item => item.state)).toEqual(["done", "unknown"]);
  database().prepare("UPDATE imports SET updated=1 WHERE id=?").run(job.id);
  recover();
  expect(all()).toEqual([]);
});

test("isolates read state and pages notices newest first while keeping older active tasks visible", () => {
  const user = "many";
  const other = "other-inbox";
  const active = createJob(user, input, "0", "old-active").job;
  database().prepare("UPDATE imports SET updated=1 WHERE id=?").run(active.id);
  for (let index = 0; index < 50; index++) {
    const { job } = createJob(user, input, "0", String(index));
    save(user, job, { state: index % 2 ? "conflict" : "failed" }, false);
  }
  expect(reports(user).some(job => job.id === active.id)).toBe(false);
  expect(reports(user, true).map(job => job.id)).toEqual([active.id]);
  const cancel = () => actionJob(user, active.id, "cancel", active.version, "", "cancel");
  expect(cancel().start).toBe(true);
  expect(cancel().start).toBe(false);
  expect(reports(user, true)).toEqual([]);
  const [first, second] = importNotices(user, true, "0", 2);
  expect([first.state, second.state]).toEqual(["cancelled", "conflict"]);
  expect(importNotices(user, true, first.id.slice("import:".length), 1)).toEqual([second]);
  expect(importNotices(other, false, "0", 100)).toEqual([]);
  markImportRead(other, first.id);
  expect(importNotices(user, true, "0", 100)).toHaveLength(51);
  markImportRead(user, first.id);
  expect(importNotices(user, true, "0", 1)).toEqual([second]);
  expect(importNotices(user, false, "0", 1)).toEqual([{ ...first, read: true }]);
  const queued = createJob(other, input, "0", "late").job;
  failQueued(other, queued, "interrupted");
  markImportRead(user, "0");
  expect(importNotices(user, true, "0", 100)).toEqual([]);
  expect(importNotices(other, true, "0", 100)).toMatchObject([{ state: "failed" }]);
});

test("binds confirmation to the snapshot and protects jobs from cancellation races", () => {
  const { job } = createJob("alice", input, "0", "first");
  expect(() => jobById("bob", job.id)).toThrow("missing");
  expect(createJob("alice", input, "0", "first").start).toBe(false);
  expect(() => createJob("alice", { ...input, name: "other" }, "0", "first")).toThrow("stale");
  const second = createJob("alice", { ...input, name: "second" }, "0", "second").job;
  expect(second.state).toBe("queued");
  save("alice", job, { snapshot, state: "ready", checkedAt: Date.now() }, false);
  expect(() => actionJob("alice", job.id, "confirm", job.version, "changed", "second")).toThrow("stale");
  const started = actionJob("alice", job.id, "confirm", job.version, snapshot.digest, "second");
  expect(started.start).toBe(true);
  expect(actionJob("alice", job.id, "confirm", job.version, snapshot.digest, "second").start).toBe(false);
  save("alice", started.job, { state: "publishing", repoId: randomId(), grantId: randomId(), creatorHash: "private" }, true);
  const confirmedId = platformTaskId(job.id, job.version + 1);
  expect(started.job.platformId).toBe(confirmedId);
  const visible = report(started.job);
  for (const field of ["grantId", "creatorHash", "credentialId", "platformId"]) expect(visible).not.toHaveProperty(field);
  expect(visible.snapshot?.lfsBytes).toBe("9007199254740995");
  const cancelled = actionJob("alice", job.id, "cancel", started.job.version, "", "cancel").job;
  expect(cancelled.state).toBe("unknown");
  expect(cancelled.platformId).toBe(confirmedId);
  expect(actionJob("alice", job.id, "cancel", started.job.version, "", "cancel"))
    .toMatchObject({ start: false, cancelId: confirmedId });
  expect(renew("alice", started.job)).toBe(false);
  expect(() => save("alice", started.job, { state: "done" }, false)).toThrow("stale");
  const retry = actionJob("alice", job.id, "retry", cancelled.version, "", "retry").job;
  expect(retry.state).toBe("queued");
  expect(retry.platformId).not.toBe(confirmedId);
  expect(actionJob("alice", job.id, "cancel", started.job.version, "", "cancel"))
    .toMatchObject({ start: false, cancelId: undefined, job: { state: "queued", platformId: retry.platformId } });
  save("alice", jobById("alice", job.id), { state: "verifying", repoId: randomId(), creatorHash: "private" }, true);
  database().prepare("UPDATE imports SET lease=1 WHERE id=?").run(job.id);
  recover();
  expect(jobById("alice", job.id).state).toBe("unknown");
});

test("expires stale previews and resumes failed history without repeating Git", () => {
  const { job } = createJob("carol", input, "0", "start");
  save("carol", job, { state: "ready", snapshot, checkedAt: Date.now() - snapshotMs - 1 }, false);
  expect(() => actionJob("carol", job.id, "confirm", job.version, snapshot.digest, "confirm")).toThrow("stale");
  database().prepare("UPDATE imports SET updated=? WHERE id=?").run(Date.now() - snapshotMs - 1, job.id);
  recover();
  const expired = jobById("carol", job.id);
  expect(expired.error).toBe("expired");
  save("carol", expired, { history: true, cursor: "page-2", gitVerified: true, repoId: randomId(), state: "failed" }, false);
  const history = actionJob("carol", job.id, "retry", expired.version, "", "resume").job;
  expect(history.state).toBe("queued");
  expect(history.cursor).toBe("page-2");
  expect(report(history)).not.toHaveProperty("cursor");
  save("carol", history, { state: "done" }, false);
});

test("admits queued jobs atomically and allows one account to queue work", () => {
  const [a, b, c, d] = ["one", "two", "three", "four"].map(user => createJob(user, input, "0", "start").job);
  expect([a.state,b.state,c.state,d.state]).toEqual(["queued","queued","queued","queued"]);
  expect(admit("three", c)).toBe(true);
  expect(admit("three", c)).toBe(false);
  save("one", a, { state: "failed" }, false);
  expect(admit("four", d)).toBe(true);
  const second = createJob("three", { ...input, name: "second" }, "0", "second").job;
  expect(second.state).toBe("queued");
  expect(admit("three", second)).toBe(false);
  save("two", b, { state: "failed" }, false);
  save("three", c, { state: "failed" }, false);
  expect(admit("three", second)).toBe(true);
  save("three", second, { state: "failed" }, false);
});

test("cancelling a queued job leaves no execution lease", () => {
  const job = createJob("queued-user", input, "0", "queued-cancel").job;
  const cancelled = actionJob("queued-user", job.id, "cancel", job.version, "", "cancel-queued").job;
  expect(cancelled.state).toBe("cancelled");
  expect(cancelled.waitingFor).toBeUndefined();
  expect(renew("queued-user", cancelled)).toBe(false);
});

test("a queued job can settle as failed after its session expires", () => {
  const job = createJob("expired-session", input, "0", "expired-queue").job;
  expect(failQueued("expired-session", job, "interrupted")).toBe(true);
  expect(jobById("expired-session", job.id).state).toBe("failed");
  expect(jobById("expired-session", job.id).error).toBe("interrupted");
  expect(failQueued("expired-session", job, "interrupted")).toBe(false);
});

/* The scheduler owns the slot. This helper still validates its atomic transition. */
test("a queued job cannot be admitted after a newer database revision", () => {
  const job = createJob("stale-user", input, "0", "stale-queue").job;
  const stale = { ...job };
  save("stale-user", job, { attempts: 1 }, false);
  expect(admit("stale-user", stale)).toBe(false);
});

test("reserves preview capacity for queued and running checks, including retries", () => {
  database().exec("DELETE FROM import_actions; DELETE FROM imports;");
  const user = "previews";
  const create = (key: string) => createJob(user, input, "0", key).job;
  const failed = create("failed");
  failQueued(user, failed, "source");
  const retry = () => actionJob(user, failed.id, "retry", failed.version, "", "retry").job;
  const ready = Array.from({ length: 17 }, (_, i) => create("ready-" + i));
  for (const job of ready) save(user, job, { state: "ready", snapshot, checkedAt: Date.now() }, false);
  const last = create("last");
  expect(() => createJob("other", input, "0", "overflow")).toThrow("busy");
  expect(() => retry()).toThrow("busy");
  save(user, last, { state: "checking", waitingFor: undefined }, true);
  expect(() => retry()).toThrow("busy");
  actionJob(user, last.id, "cancel", last.version, "", "cancel");
  expect(retry().state).toBe("queued");
  const first = ready[0];
  actionJob(user, first.id, "confirm", first.version, snapshot.digest, "confirm");
  expect(create("replacement").state).toBe("queued");
});

test("expired execution leases do not consume global admission capacity", () => {
  database().exec("DELETE FROM import_actions; DELETE FROM imports;");
  const expired = createJob("capacity-expired", input, "0", "capacity-expired").job;
  save("capacity-expired", expired, { state: "checking" }, true);
  database().prepare("UPDATE imports SET lease=? WHERE id=?").run(Date.now() - 1, expired.id);
  for (let index = 0; index < 17; index += 1) {
    const user = "capacity-queued";
    expect(createJob(user, { ...input, name: "queued-" + index }, "0", String(index)).job.state).toBe("queued");
  }
  expect(createJob("capacity-admitted", { ...input, name: "admitted" }, "0", "capacity-admitted").job.state).toBe("queued");
  expect(() => createJob("capacity-rejected", { ...input, name: "rejected" }, "0", "capacity-rejected")).toThrow("busy");
});

test("recovers all owners in durable FIFO order and fences interrupted publications", () => {
  database().exec("DELETE FROM import_actions; DELETE FROM imports;");
  const users = ["anna", "anna", "bob", "anna", "chris", "bob"];
  const jobs = users.map((user, i) => createJob(user, input, "0", String(i)).job);
  database().prepare("UPDATE imports SET updated=?").run(Date.now());
  expect(queuedJobs().map(job => job.id)).toEqual(jobs.map(job => job.id));
  for (const index of [0, 2]) {
    expect(admit(users[index], jobs[index])).toBe(true);
    if (index === 2) save(users[index], jobs[index], { state: "publishing", creatorHash: "private" }, true);
  }
  database().exec("UPDATE imports SET lease=1 WHERE lease>0");
  recover();
  expect(jobById("anna", jobs[0].id).state).toBe("failed");
  expect(jobById("bob", jobs[2].id).state).toBe("unknown");
  expect(queuedJobs().map(job => job.user)).toEqual(["anna", "anna", "chris", "bob"]);
});

test("an interrupted queued retry preserves an unverified repository", () => {
  database().exec("DELETE FROM import_actions; DELETE FROM imports;");
  const { job } = createJob("alice", input, "0", "uncertain");
  save("alice", job, { state: "unknown", repoId: randomId(), creatorHash: "private" }, false);
  const retry = actionJob("alice", job.id, "retry", job.version, "", "verify").job;
  expect(failQueued("alice", retry, "interrupted")).toBe(true);
  expect(jobById("alice", job.id)).toMatchObject({ state: "unknown", error: "interrupted", repoId: job.repoId });
  expect(queuedJobs()).toHaveLength(0);
});

test("self-managed GitLab accepts HTTP directly and keeps credentials bound to the exact root", () => {
  const site = { ...selfManaged, instance: "http://git.test:8080/base" };
  const source = site.instance + "/69520/sigmaos.git";
  const row = { ...site, id: randomId(), label: "gitlab", version: 0 };
  expect(instanceRoot("http://GIT.test:8080/base/", site.provider)).toBe(site.instance);
  expect(instanceRoot("http://git.test:80/", site.provider)).toBe("http://git.test");
  expect(saveCredential("http-user", row, originalToken)).toBe(true);
  const sites = instances(credentials("http-user"));
  expect(parseSource(source, sites)).toEqual({ ...site, source, name: "sigmaos" });
  expect(sourceToken("http-user", row.id, site)).toBe(originalToken);
  for (const instance of ["https://git.test:8080/base", "http://git.test/base", "http://other.test:8080/base",
    "http://git.test:8080", site.instance + "2", site.instance + "/sub"]) {
    expect(() => sourceToken("http-user", row.id, { ...site, instance })).toThrow();
  }
  for (const provider of ["github", "gitlab", "ghes"] as const) {
    expect(instanceRoot(site.instance, provider)).toBeNull();
    expect(parseSource(source, instances([{ ...site, provider }]))).toBeNull();
    expect(() => sourceToken("http-user", row.id, { ...site, provider })).toThrow();
  }
  expect(removeCredential("http-user", row.id, 1)).toBe(true);
  expect(parseSource(source, instances(credentials("http-user")))).toBeNull();
});

test("credential validation returns all bad fields and normalizes duplicate names per instance", () => {
  const input = { ...selfManaged, label: "reader", token: originalToken };
  expect(credentialErrors({ ...input, label: "  ", token: "not valid", instance: "git.test" }, []))
    .toEqual({ label: "label_invalid", token: "token_invalid", instance: "instance_invalid" });
  expect(credentialErrors({ ...input, instance: privateUrl + "/" }, [input])).toEqual({ label: "label_duplicate" });
  expect(credentialErrors({ ...input, token: "reader" }, [])).toEqual({ token: "token_matches_label" });
  expect(credentialErrors({ ...input, instance: "http://git.test" }, [input])).toEqual({});
  for (const url of ["http://gitlab.com.", "http://github.com", "http:///git.test", "http://git.test:0",
    "http://user@git.test", "http://git.test?test", "http://git.test/a#b", privateUrl + "/api/v4/", privateUrl + "/repo.git"]) {
    expect(instanceRoot(url, selfManaged.provider)).toBeNull();
  }
});

test("expired snapshots free all preview slots before the next background sweep", () => {
  database().exec("DELETE FROM import_actions; DELETE FROM imports;");
  const expired = Array.from({ length: 18 }, (_, i) => createJob("preview", input, "0", String(i)).job);
  for (const job of expired) save("preview", job, { state: "ready", checkedAt: Date.now() - snapshotMs - 1, snapshot }, false);
  expect(createJob("another", input, "0", "new").start).toBe(true);
  recover();
  for (const job of expired) expect(jobById("preview", job.id)).toMatchObject({ state: "failed", error: "expired" });
});

test.describe("platform import claims", () => {
  const saved = new Map(["OPENGIT_GRPC_TARGET", "WEB_SESSION_KEY", "WEB_SESSION_DB"].map(key => [key, process.env[key]]));
  test.beforeEach(() => {
    database().exec("DELETE FROM import_actions; DELETE FROM imports;");
    closeSessionStoreForTests();
    process.env.OPENGIT_GRPC_TARGET = "example.test:443";
    process.env.WEB_SESSION_KEY = randomBytes(32).toString("base64");
    process.env.WEB_SESSION_DB = join(root, randomId());
  });
  test.afterEach(() => {
    closeSessionStoreForTests();
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  function claim() {
    const actor = "alice";
    const session = createSession(actor, randomId());
    const user = account(actor);
    const job = createJob(user, input, "0", "submit", session).job;
    const payload = JSON.stringify({ account: user, job_id: job.id, version: job.version });
    const task = { id: job.platformId, kind: "repository.import", actor, leaseToken: randomId(), payload };
    const receipts: string[] = [];
    const client = {
      async failPlatformTask() { receipts.push("fail"); return { applied: true }; },
      async releasePlatformTask() { receipts.push("release"); return { applied: true }; },
      async completePlatformTask() { receipts.push("complete"); return { applied: true }; },
      async getPlatformTask() { return { state: receipts.length < 5 ? "queued" : "failed" }; },
    } as unknown as Access["client"];
    return { client, task, user, job, receipts, session };
  }

  test("releases a full local slot without consuming a platform attempt", async () => {
    const { client, task, user, job, session, receipts } = claim();
    for (const key of ["first", "second"]) expect(admit(user, createJob(user, input, "0", key).job)).toBe(true);
    await dispatch(client, task, async () => ({ client, session, user }));
    expect(receipts).toEqual(["release"]);
    expect(jobById(user, job.id).state).toBe("queued");
  });

  test("stops queueing when Rust exhausts temporary authorization retries", async () => {
    const { client, task, user, job, receipts, session } = claim();
    for (let n = 1; n <= 5; n++) {
      await dispatch(client, task, async () => { throw new OpenGitGrpcError(status.UNAVAILABLE); });
      expect(jobById(user, job.id).state).toBe(n === 5 ? "failed" : "queued");
    }
    expect(receipts).toEqual(Array(5).fill("fail"));
    const failed = jobById(user, job.id);
    const retry = actionJob(user, job.id, "retry", failed.version, "", "again", session).job;
    expect(retry.platformId).not.toBe(task.id);
    await dispatch(client, task);
    expect(receipts.at(-1)).toBe("fail");
    expect(jobById(user, job.id).state).toBe("queued");
  });

  test("reconciles terminal platform state after restart and never confirms a failed job", async () => {
    const { client, task, user, job, receipts } = claim();
    client.getPlatformTask = async () => { throw new OpenGitGrpcError(status.UNAVAILABLE); };
    await recoverImports(client);
    expect(jobById(user, job.id).state).toBe("queued");
    client.getPlatformTask = async () => ({ state: "failed" });
    await recoverImports(client);
    expect(jobById(user, job.id)).toMatchObject({ state: "failed", error: "unavailable" });
    await dispatch(client, task);
    expect(receipts).toEqual(["fail"]);
  });

  test("recovers a lost publication lease as unverified and refuses a success receipt", async () => {
    const { client, task, user, job, receipts } = claim();
    expect(admit(user, job)).toBe(true);
    save(user, job, { state: "publishing", repoId: randomId() }, true);
    database().prepare("UPDATE imports SET lease=1 WHERE id=?").run(job.id);
    await recoverImports(client);
    await dispatch(client, task);
    expect(jobById(user, job.id)).toMatchObject({ state: "unknown", error: "interrupted" });
    expect(receipts).toEqual(["fail"]);
  });
});
