/**
 * [INPUT]: 不透明会话 Cookie、服务端会话记录和私有存储配置。
 * [OUTPUT]: 加密 SQLite 会话、Cookie 生命周期、后台任务会话检查和就绪状态所需的密钥/存储检查。
 * [POS]: Web BFF 认证与就绪边界，浏览器不接收上游令牌。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { randomBytes, createCipheriv, createDecipheriv, createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { cookies } from "next/headers";
import { deleteEventCursorsForSession } from "@/lib/events/cursor-store";
import { cancelSessionStreams } from "@/lib/events/stream-registry";

const SESSION_COOKIE = process.env.NODE_ENV === "production" ? "__Host-opengit_session" : "opengit_session";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const SESSION_IDLE_TTL_MS = 30 * 60 * 1000;
const SESSION_DB_PATH = process.env.WEB_SESSION_DB?.trim() || "/tmp/opengit-web-session.sqlite";
const SESSION_KEY_CONTEXT = "opengit-web-session-v1";

export type Session = { id: string; login: string; display: string; admin: boolean; token: string; expiresAt: number };
type SessionPayload = Pick<Session, "login" | "display" | "admin" | "token">;
type SessionRow = { id_hash: string; login: string; payload: Uint8Array; expires_at: number; idle_expires_at: number };
let database: DatabaseSync | undefined;
let developmentKey: Buffer | undefined;

function sessionDatabase(busyTimeout = 5000): DatabaseSync {
  if (database) return database;
  if (process.env.NODE_ENV === "production" && !process.env.WEB_SESSION_DB?.trim()) {
    throw new Error("WEB_SESSION_DB is required in production.");
  }
  mkdirSync(dirname(resolve(SESSION_DB_PATH)), { recursive: true });
  const store = new DatabaseSync(SESSION_DB_PATH);
  try {
    store.exec(`PRAGMA busy_timeout = ${busyTimeout}; PRAGMA journal_mode = WAL;`);
    store.exec(`CREATE TABLE IF NOT EXISTS web_sessions (
      id_hash TEXT PRIMARY KEY, login TEXT NOT NULL, payload BLOB NOT NULL, expires_at INTEGER NOT NULL,
      idle_expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL
    )`);
    const columns = store.prepare("PRAGMA table_info(web_sessions)").all() as Array<{ name?: string }>;
    if (!columns.some((column) => column.name === "id_hash") || !columns.some((column) => column.name === "login")) {
      store.exec("DROP TABLE web_sessions");
      store.exec(`CREATE TABLE web_sessions (
        id_hash TEXT PRIMARY KEY, login TEXT NOT NULL, payload BLOB NOT NULL, expires_at INTEGER NOT NULL,
        idle_expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL
      )`);
    }
    store.exec("PRAGMA busy_timeout = 5000");
    database = store;
    return store;
  } catch (error) {
    store.close();
    throw error;
  }
}

function configuredKey(): Buffer {
  const configured = process.env.WEB_SESSION_KEY?.trim();
  if (configured) {
    if (!/^(?:[A-Za-z0-9+/]{4}){10}[A-Za-z0-9+/]{3}=$/.test(configured)) {
      throw new Error("WEB_SESSION_KEY must be a Base64-encoded 32-byte key.");
    }
    const decoded = Buffer.from(configured, "base64");
    if (decoded.length !== 32) throw new Error("WEB_SESSION_KEY must be a Base64-encoded 32-byte key.");
    return decoded;
  }
  if (process.env.NODE_ENV === "production") throw new Error("WEB_SESSION_KEY is required in production.");
  developmentKey ??= createHash("sha256").update(`${SESSION_KEY_CONTEXT}:${process.cwd()}`).digest();
  return developmentKey;
}

function sessionHash(id: string): string {
  return createHash("sha256").update(id).digest("hex");
}

function encrypt(id: string, payload: SessionPayload): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", configuredKey(), iv);
  cipher.setAAD(Buffer.from(`${id}\n${payload.login}`, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(payload))), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}

function decrypt(id: string, login: string, value: Uint8Array): SessionPayload | null {
  try {
    const bytes = Buffer.from(value);
    if (bytes.length < 28) return null;
    const decipher = createDecipheriv("aes-256-gcm", configuredKey(), bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(`${id}\n${login}`, "utf8"));
    decipher.setAuthTag(bytes.subarray(12, 28));
    const plaintext = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
    const parsed: unknown = JSON.parse(plaintext.toString("utf8"));
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    if (typeof record.login !== "string" || typeof record.display !== "string" || typeof record.token !== "string" || typeof record.admin !== "boolean") return null;
    if (record.login !== login) return null;
    return { login: record.login, display: record.display, token: record.token, admin: record.admin };
  } catch { return null; }
}

function removeExpired(now: number): void {
  sessionDatabase().prepare("DELETE FROM web_sessions WHERE expires_at <= ? OR idle_expires_at <= ?").run(now, now);
}

export function checkSessionStore(): boolean {
  let store: DatabaseSync | undefined;
  try {
    configuredKey();
    store = sessionDatabase(250);
    store.exec("PRAGMA busy_timeout = 250");
    const row = store.prepare("PRAGMA quick_check(1)").get() as Record<string, unknown> | undefined;
    if (!row || Object.values(row)[0] !== "ok") return false;
    // 短事务执行无数据变更的写语句，再回滚，检查写路径并且不改变会话。
    store.exec("BEGIN IMMEDIATE; UPDATE web_sessions SET last_seen_at=last_seen_at WHERE 0; ROLLBACK;");
    return true;
  } catch {
    try { store?.exec("ROLLBACK"); } catch { /* 没有活动事务。 */ }
    return false;
  } finally {
    try { store?.exec("PRAGMA busy_timeout = 5000"); } catch { /* 检查失败时仍返回脱敏状态。 */ }
  }
}

// 后台轮询不延长用户会话。
export function activeSession(session: Session): boolean {
  const now = Date.now();
  return !!sessionDatabase().prepare("SELECT 1 FROM web_sessions WHERE id_hash=? AND login=? AND expires_at>? AND idle_expires_at>?")
    .get(sessionHash(session.id), session.login, now, now);
}

export async function currentSession(): Promise<Session | null> {
  const id = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!id || !/^[a-f0-9]{64}$/i.test(id)) return null;
  const now = Date.now();
  removeExpired(now);
  const row = sessionDatabase().prepare("SELECT id_hash, login, payload, expires_at, idle_expires_at FROM web_sessions WHERE id_hash = ?").get(sessionHash(id)) as SessionRow | undefined;
  if (!row || row.expires_at <= now || row.idle_expires_at <= now) return null;
  const payload = decrypt(id, row.login, row.payload);
  if (!payload) { sessionDatabase().prepare("DELETE FROM web_sessions WHERE id_hash = ?").run(sessionHash(id)); return null; }
  const idleExpiresAt = Math.min(row.expires_at, now + SESSION_IDLE_TTL_MS);
  sessionDatabase().prepare("UPDATE web_sessions SET idle_expires_at = ?, last_seen_at = ? WHERE id_hash = ?").run(idleExpiresAt, now, sessionHash(id));
  return { id, ...payload, expiresAt: row.expires_at };
}

export function sessionCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: SESSION_TTL_MS / 1000,
  };
}

export function createSession(login: string, token: string, display = login, admin = false): Session {
  const id = randomBytes(32).toString("hex");
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  sessionDatabase().prepare("INSERT INTO web_sessions (id_hash, login, payload, expires_at, idle_expires_at, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(sessionHash(id), login, encrypt(id, { login, token, display, admin }), expiresAt, Math.min(expiresAt, now + SESSION_IDLE_TTL_MS), now, now);
  return { id, login, display, admin, token, expiresAt };
}

export async function deleteCurrentSession() {
  const store = await cookies();
  const id = store.get(SESSION_COOKIE)?.value;
  if (id && /^[a-f0-9]{64}$/i.test(id)) {
    sessionDatabase().prepare("DELETE FROM web_sessions WHERE id_hash = ?").run(sessionHash(id));
    deleteEventCursorsForSession(id);
    cancelSessionStreams(id);
  }
  store.delete(SESSION_COOKIE);
}

export { SESSION_COOKIE };
