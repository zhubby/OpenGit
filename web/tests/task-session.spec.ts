/**
 * [INPUT]: 独立 SQLite 会话库、随机密钥和绑定任务版本的会话引用。
 * [OUTPUT]: 浏览器续期与重启、单会话和全账号撤销、后台只读恢复、即时过期、间隔清理和清理失败重试回归。
 * [POS]: Web 与后台任务的会话授权边界，不访问已有会话库和上游服务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as auth from "../lib/auth/session";
import { closeEventCursorStoreForTests, recordIssuedEvent, validateEventCursor } from "../lib/events/cursor-store";
import { registerSessionStream } from "../lib/events/stream-registry";

const previous = { db: process.env.WEB_SESSION_DB, key: process.env.WEB_SESSION_KEY };
const binding = JSON.stringify(["imports", "alice", "job", 4]);
let directory: string;
let db: DatabaseSync;

test.beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "opengit-task-session-"));
  process.env.WEB_SESSION_DB = join(directory, "sessions.sqlite");
  process.env.WEB_SESSION_KEY = randomBytes(32).toString("base64");
  auth.closeSessionStoreForTests();
  db = new DatabaseSync(process.env.WEB_SESSION_DB);
});

test.afterAll(() => {
  closeEventCursorStoreForTests();
  db?.close();
  auth.closeSessionStoreForTests();
  if (previous.db === undefined) delete process.env.WEB_SESSION_DB; else process.env.WEB_SESSION_DB = previous.db;
  if (previous.key === undefined) delete process.env.WEB_SESSION_KEY; else process.env.WEB_SESSION_KEY = previous.key;
  rmSync(directory, { recursive: true, force: true });
});

function issue() {
  const session = auth.createSession("alice", randomBytes(32).toString("hex"), "Alice", true);
  const hash = createHash("sha256").update(session.id).digest("hex");
  return { session, hash, sealed: auth.sealTaskSession(session, binding) };
}

test("renews only the seven-day idle window, even after reopening the database", () => {
  const day = 86_400_000;
  const originalNow = Date.now;
  const start = originalNow();
  let now = start;
  Date.now = () => now;
  try {
    const { session, hash } = issue();
    const idle = () => db.prepare("SELECT idle_expires_at FROM web_sessions WHERE id_hash=?").get(hash)?.idle_expires_at;
    expect(auth.sessionCookieOptions().maxAge).toBe(30 * 86400);
    expect(auth.sessionCookieOptions(false)).not.toHaveProperty("maxAge");
    expect(session.expiresAt).toBe(start + 30 * day);
    expect(idle()).toBe(start + 7 * day);
    const abandoned = issue();
    auth.closeSessionStoreForTests();
    for (const elapsed of [6, 12, 18, 24, 29]) {
      now = start + elapsed * day;
      expect(auth.sessionFromCookie(session.id)?.expiresAt).toBe(session.expiresAt);
      expect(idle()).toBe(Math.min(now + 7 * day, session.expiresAt));
      if (elapsed === 6) {
        now = start + 7 * day;
        expect(auth.sessionFromCookie(abandoned.session.id)).toBeNull();
      }
    }
    now = session.expiresAt;
    expect(auth.sessionFromCookie(session.id)).toBeNull();
  } finally { Date.now = originalNow; }
});

test("an upgrade retains valid legacy deadlines and cannot restore expired logins", () => {
  const { session, hash } = issue();
  const legacyExpiry = Date.now() + 12 * 3600_000;
  db.prepare("UPDATE web_sessions SET expires_at=?, idle_expires_at=? WHERE id_hash=?")
    .run(legacyExpiry, Date.now() + 1800_000, hash);
  auth.closeSessionStoreForTests();
  expect(auth.sessionFromCookie(session.id)?.expiresAt).toBe(legacyExpiry);
  expect(db.prepare("SELECT idle_expires_at FROM web_sessions WHERE id_hash=?").get(hash)?.idle_expires_at).toBe(legacyExpiry);
  db.prepare("UPDATE web_sessions SET idle_expires_at=0 WHERE id_hash=?").run(hash);
  expect(auth.sessionFromCookie(session.id)).toBeNull();
});

test("revoking a login closes only that account's streams, cursors and task sessions", () => {
  const first = issue();
  const second = issue();
  const other = auth.createSession("bob", randomBytes(32).toString("hex"));
  const closed: string[] = [];
  const keys = [first.session, second.session, other].map(({ id, login }) => {
    const key = { sessionId: id, login, repoId: "a".repeat(32), epoch: "test" };
    registerSessionStream(id, login, () => closed.push(login));
    recordIssuedEvent(key, "1");
    return key;
  });
  auth.revokeLoginSessions("alice");
  expect(closed).toEqual(["alice", "alice"]);
  for (const { session, sealed } of [first, second]) {
    expect(auth.activeSession(session)).toBe(false);
    expect(auth.restoreTaskSession(sealed, binding)).toBeNull();
  }
  expect(auth.activeSession(other)).toBe(true);
  expect(keys.map(key => validateEventCursor(key, BigInt(1)).ok)).toEqual([false, false, true]);
  auth.revokeSession(other.id);
});

test("reopens the original session without extending the idle or absolute deadline", () => {
  const { session, hash, sealed } = issue();
  db.prepare("UPDATE web_sessions SET last_seen_at=1, idle_expires_at=? WHERE id_hash=?").run(Date.now() + 60_000, hash);
  const deadlines = db.prepare("SELECT last_seen_at, idle_expires_at, expires_at FROM web_sessions WHERE id_hash=?");
  const before = deadlines.get(hash);
  auth.closeSessionStoreForTests();
  expect(auth.restoreTaskSession(sealed, binding)).toEqual(session);
  expect(deadlines.get(hash)).toEqual(before);
});

test("only seals the random session identifier and rejects altered bindings or ciphertext", () => {
  const { session, sealed } = issue();
  expect(sealed).not.toContain(session.id);
  expect(sealed).not.toContain(session.token);
  const different = auth.sealTaskSession({ ...session, token: "unused" }, binding);
  expect(different).not.toBe(sealed);
  expect(auth.restoreTaskSession(different, binding)).toEqual(session);
  for (const other of [["imports", "alice", "job", 5], ["imports", "alice", "other", 4], ["imports", "bob", "job", 4]]) {
    expect(auth.restoreTaskSession(sealed, JSON.stringify(other))).toBeNull();
  }
  const altered = Buffer.from(sealed, "base64url");
  altered[altered.length - 1] ^= 1;
  for (const bad of [altered.toString("base64url"), "", sealed.slice(1), sealed + "!", session.id]) {
    expect(auth.restoreTaskSession(bad, binding)).toBeNull();
  }
});

test("logout invalidates the binding even when the same login has another active session", () => {
  const original = issue();
  const next = issue();
  auth.revokeSession(original.session.id);
  expect(auth.restoreTaskSession(original.sealed, binding)).toBeNull();
  expect(auth.restoreTaskSession(next.sealed, binding)).toEqual(next.session);
});

test("rejects either deadline expiring and leaves the expired rows untouched", () => {
  for (const column of ["idle_expires_at", "expires_at"]) {
    const { hash, sealed } = issue();
    db.prepare(`UPDATE web_sessions SET ${column}=? WHERE id_hash=?`).run(Date.now(), hash);
    expect(auth.restoreTaskSession(sealed, binding)).toBeNull();
    expect(db.prepare("SELECT 1 FROM web_sessions WHERE id_hash=?").get(hash)).toBeDefined();
  }
});

test("rejects changes to the original login or authenticated session payload", () => {
  const { hash, sealed } = issue();
  db.prepare("UPDATE web_sessions SET login='bob' WHERE id_hash=?").run(hash);
  expect(auth.restoreTaskSession(sealed, binding)).toBeNull();
  const other = issue();
  db.prepare("UPDATE web_sessions SET login='alice', payload=(SELECT payload FROM web_sessions WHERE id_hash=?) WHERE id_hash=?")
    .run(other.hash, hash);
  expect(auth.restoreTaskSession(sealed, binding)).toBeNull();
});

test("coalesces sweeps without extending expired sessions or cleaning during task reads", () => {
  const originalNow = Date.now;
  const start = originalNow();
  let now = start;
  Date.now = () => now;
  try {
    const live = issue();
    const idle = issue();
    const absolute = issue();
    const untouched = issue();
    const exists = db.prepare("SELECT 1 FROM web_sessions WHERE id_hash=?");
    db.prepare("UPDATE web_sessions SET idle_expires_at=? WHERE id_hash IN (?,?)")
      .run(start + 1, idle.hash, untouched.hash);
    db.prepare("UPDATE web_sessions SET expires_at=? WHERE id_hash=?").run(start + 1, absolute.hash);

    auth.closeSessionStoreForTests();
    expect(auth.sessionFromCookie(live.session.id)).toEqual(live.session);
    now += 1;
    for (const expired of [idle, absolute]) {
      expect(auth.restoreTaskSession(expired.sealed, binding)).toBeNull();
      expect(exists.get(expired.hash)).toBeDefined();
      expect(auth.sessionFromCookie(expired.session.id)).toBeNull();
      expect(exists.get(expired.hash)).toBeUndefined();
    }
    now = start + 999;
    expect(auth.sessionFromCookie(live.session.id)).toEqual(live.session);
    expect(exists.get(untouched.hash)).toBeDefined();
    now = start + 1_000;
    expect(auth.restoreTaskSession(untouched.sealed, binding)).toBeNull();
    expect(exists.get(untouched.hash)).toBeDefined();
    expect(auth.sessionFromCookie(live.session.id)).toEqual(live.session);
    expect(exists.get(untouched.hash)).toBeUndefined();
  } finally { Date.now = originalNow; }
});

test("retries failed sweeps and handles a backwards clock or a reopened store", () => {
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  try {
    const live = issue();
    auth.closeSessionStoreForTests();
    const read = () => auth.sessionFromCookie(live.session.id);
    expect(read()).toEqual(live.session);
    const expire = () => {
      const { hash } = issue();
      db.prepare("UPDATE web_sessions SET idle_expires_at=0 WHERE id_hash=?").run(hash);
      return () => db.prepare("SELECT 1 FROM web_sessions WHERE id_hash=?").get(hash);
    };
    const stale = expire();
    now += 1_000;
    const store = auth.sessionDatabase();
    store.exec("CREATE TEMP TRIGGER fail_sweep BEFORE DELETE ON web_sessions BEGIN SELECT RAISE(ABORT, 'sweep failed'); END");
    try {
      expect(read).toThrow(/sweep failed/);
      expect(stale()).toBeDefined();
    } finally { store.exec("DROP TRIGGER fail_sweep"); }
    expect(read()).toEqual(live.session);
    expect(stale()).toBeUndefined();

    const afterRollback = expire();
    now -= 1;
    expect(read()).toEqual(live.session);
    expect(afterRollback()).toBeUndefined();

    const afterRestart = expire();
    auth.closeSessionStoreForTests();
    expect(read()).toEqual(live.session);
    expect(afterRestart()).toBeUndefined();
  } finally { Date.now = originalNow; }
});
