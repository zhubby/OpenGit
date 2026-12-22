/**
 * [INPUT]: 独立 SQLite 会话库、随机密钥和绑定任务版本的会话引用。
 * [OUTPUT]: 原会话只读恢复、退出与过期、密文篡改和跨任务误用回归。
 * [POS]: 后台任务授权边界，不访问已有会话库和上游服务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as auth from "../lib/auth/session";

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
  db.prepare("DELETE FROM web_sessions WHERE id_hash=?").run(original.hash);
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
