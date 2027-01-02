/**
 * [INPUT]: 不透明会话 Cookie、任务绑定信息、服务端会话记录和私有存储配置。
 * [OUTPUT]: Web 本机共享的 SQLite 连接、加密会话、可选持久 Cookie、闲置续期、逐次过期检查与间隔清理、单设备和全账号撤销、任务只读恢复与就绪检查。
 * [POS]: Web BFF 认证与就绪边界，浏览器不接收上游令牌。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { randomBytes, createCipheriv, createDecipheriv, createHash, createHmac } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { cookies } from "next/headers";
import { deleteEventCursorsForLogin, deleteEventCursorsForSession } from "@/lib/events/cursor-store";
import { cancelLoginStreams, cancelSessionStreams } from "@/lib/events/stream-registry";

export function secureCookies(): boolean {
  return process.env.WEB_COOKIE_SECURE?.trim() === "false" ? false : process.env.NODE_ENV === "production";
}

const SESSION_COOKIE = secureCookies() ? "__Host-opengit_session" : "opengit_session";
const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_TTL_MS = 30 * DAY_MS;
const SESSION_IDLE_TTL_MS = 7 * DAY_MS;
const SESSION_CLEANUP_INTERVAL_MS = 1_000;
const SESSION_KEY_CONTEXT = "opengit-web-session-v1";

export type Session = { id: string; login: string; display: string; admin: boolean; token: string; expiresAt: number };
type SessionPayload = Pick<Session, "login" | "display" | "admin" | "token">;
type SessionRow = { id_hash: string; login: string; payload: Uint8Array; expires_at: number; idle_expires_at: number };
let database: DatabaseSync | undefined;
let lastCleanupAt: number | undefined;
let developmentKey: Buffer | undefined;

export function sessionDatabase(busyTimeout = 5000): DatabaseSync {
  if (database) return database;
  if (process.env.NODE_ENV === "production" && !process.env.WEB_SESSION_DB?.trim()) {
    throw new Error("WEB_SESSION_DB is required in production.");
  }
  const path = process.env.WEB_SESSION_DB?.trim() || "/tmp/opengit-web-session.sqlite";
  mkdirSync(dirname(resolve(path)), { recursive: true });
  const store = new DatabaseSync(path);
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
    store.exec(`CREATE TABLE IF NOT EXISTS web_deployment (
      revision INTEGER PRIMARY KEY, actor TEXT NOT NULL, updated_at INTEGER NOT NULL, settings TEXT NOT NULL
    )`);
    store.exec("PRAGMA busy_timeout = 5000");
    database = store;
    return store;
  } catch (error) {
    store.close();
    throw error;
  }
}

export function closeSessionStoreForTests(): void {
  database?.close();
  database = undefined;
  lastCleanupAt = undefined;
}

function configuredKey(): Buffer {
  const configured = process.env.WEB_SESSION_KEY?.trim() || (process.env.WEB_SESSION_KEY_FILE?.trim()
    ? readFileSync(process.env.WEB_SESSION_KEY_FILE.trim(), "utf8").trim()
    : "");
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

function seal(key: Buffer, binding: string, plaintext: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(binding));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}

function unseal(key: Buffer, binding: string, bytes: Uint8Array): Buffer {
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(binding));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
}

function encrypt(id: string, payload: SessionPayload): Buffer {
  return seal(configuredKey(), `${id}\n${payload.login}`, Buffer.from(JSON.stringify(payload)));
}

function decrypt(id: string, login: string, value: Uint8Array): SessionPayload | null {
  try {
    if (value.length < 28) return null;
    const plaintext = unseal(configuredKey(), `${id}\n${login}`, value);
    const parsed: unknown = JSON.parse(plaintext.toString("utf8"));
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    if (typeof record.login !== "string" || typeof record.display !== "string" || typeof record.token !== "string" || typeof record.admin !== "boolean") return null;
    if (record.login !== login) return null;
    return { login: record.login, display: record.display, token: record.token, admin: record.admin };
  } catch { return null; }
}

function removeExpired(now: number): void {
  // 仅合并同一连接上的全表清理。时钟回拨或上次清理失败时立即重试。
  if (lastCleanupAt !== undefined && now >= lastCleanupAt && now - lastCleanupAt < SESSION_CLEANUP_INTERVAL_MS) return;
  sessionDatabase().prepare("DELETE FROM web_sessions WHERE expires_at <= ? OR idle_expires_at <= ?").run(now, now);
  lastCleanupAt = now;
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

function readSession(id: string, interactive: boolean): Session | null {
  const now = Date.now();
  if (interactive) removeExpired(now);
  const hash = sessionHash(id);
  const row = sessionDatabase().prepare("SELECT id_hash, login, payload, expires_at, idle_expires_at FROM web_sessions WHERE id_hash = ?").get(hash) as SessionRow | undefined;
  if (!row) return null;
  if (row.expires_at <= now || row.idle_expires_at <= now) {
    // 清理间隔内仍即时拒绝过期会话。删除前复核期限，避免误删刚被其他连接续期的记录。
    if (interactive) sessionDatabase().prepare("DELETE FROM web_sessions WHERE id_hash = ? AND (expires_at <= ? OR idle_expires_at <= ?)").run(hash, now, now);
    return null;
  }
  const payload = decrypt(id, row.login, row.payload);
  if (!payload) {
    if (interactive) sessionDatabase().prepare("DELETE FROM web_sessions WHERE id_hash = ?").run(hash);
    return null;
  }
  if (interactive) {
    const idleExpiresAt = Math.min(row.expires_at, now + SESSION_IDLE_TTL_MS);
    sessionDatabase().prepare("UPDATE web_sessions SET idle_expires_at = ?, last_seen_at = ? WHERE id_hash = ?").run(idleExpiresAt, now, hash);
  }
  return { id, ...payload, expiresAt: row.expires_at };
}

export function sessionFromCookie(id: string | undefined): Session | null {
  return id && /^[a-f0-9]{64}$/i.test(id) ? readSession(id, true) : null;
}

export async function currentSession(): Promise<Session | null> {
  return sessionFromCookie((await cookies()).get(SESSION_COOKIE)?.value);
}

function taskSessionKey(): Buffer {
  return createHmac("sha256", configuredKey()).update("opengit/task-session/v1").digest();
}

// 只封存随机会话 ID。任务提供绑定信息，令牌始终从原会话读取。
export function sealTaskSession(session: Session, binding: string): string {
  if (!binding || !/^[a-f0-9]{64}$/.test(session.id)) throw new Error("Invalid task session binding.");
  return seal(taskSessionKey(), binding, Buffer.from(session.id, "hex")).toString("base64url");
}

export function restoreTaskSession(sealed: string, binding: string): Session | null {
  // 12 字节 IV、16 字节认证标签和 32 字节会话 ID。
  if (!binding || !/^[A-Za-z0-9_-]{80}$/.test(sealed)) return null;
  let id: string;
  try {
    id = unseal(taskSessionKey(), binding, Buffer.from(sealed, "base64url")).toString("hex");
  } catch { return null; }
  return readSession(id, false);
}

export function sessionCookieOptions(remember = true) {
  return {
    httpOnly: true,
    secure: secureCookies(),
    sameSite: "lax" as const,
    path: "/",
    ...(remember ? { maxAge: SESSION_TTL_MS / 1000 } : {}),
  };
}

export function createSession(login: string, token: string, display = login, admin = false): Session {
  const id = randomBytes(32).toString("hex");
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  sessionDatabase().prepare("INSERT INTO web_sessions (id_hash, login, payload, expires_at, idle_expires_at, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(sessionHash(id), login, encrypt(id, { login, token, display, admin }), expiresAt, Math.min(expiresAt, now + SESSION_IDLE_TTL_MS), now, now);
  return { id, login, display, admin, token, expiresAt };
}

export function revokeLoginSessions(login: string) {
  sessionDatabase().prepare("DELETE FROM web_sessions WHERE login = ?").run(login);
  cancelLoginStreams(login);
  deleteEventCursorsForLogin(login);
}

export function revokeSession(id: string) {
  sessionDatabase().prepare("DELETE FROM web_sessions WHERE id_hash = ?").run(sessionHash(id));
  cancelSessionStreams(id);
  deleteEventCursorsForSession(id);
}

export async function clearSessionCookies() {
  const store = await cookies();
  const expired = { ...sessionCookieOptions(), maxAge: 0 };
  store.set(SESSION_COOKIE, "", expired);
  store.set(secureCookies() ? "__Host-opengit_csrf" : "opengit_csrf", "", { ...expired, httpOnly: false });
}

export { SESSION_COOKIE };
