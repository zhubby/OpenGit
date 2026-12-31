/**
 * [INPUT]: Web 会话身份、仓库事件代次与客户端确认或上游签发的事件 ID。
 * [OUTPUT]: SQLite 持久化绑定游标、逐帧或整页递增签发上界、按会话或账号清理、定期过期与冷初始化失败后重试。
 * [POS]: 单 Web 实例的 SSE 持久恢复边界，初始化完整成功后才缓存连接。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { platformTasks } from "../tasks/scheduler";

export const EVENT_CURSOR_FILTER_VERSION = "repo-v1";
export const EVENT_CURSOR_IDLE_TTL_MS = 30 * 60 * 1000;
export const EVENT_CURSOR_CLEANUP_INTERVAL_MS = 5 * 60 * 1000;
const MAX_EVENT_ID = BigInt("9223372036854775807");
const DECIMAL_ID = /^(?:0|[1-9][0-9]*)$/;

export type EventCursorKey = {
  sessionId: string;
  login: string;
  repoId: string;
  epoch: string;
  filterVersion?: string;
  sessionExpiresAt?: number;
};

export type EventCursor = {
  sessionIdHash: string;
  login: string;
  repoId: string;
  filterVersion: string;
  epoch: string;
  maxIssuedId: string;
  updatedAt: number;
  expiresAt: number;
};

export type EventCursorValidation =
  | { ok: true; cursor: EventCursor }
  | { ok: false; reason: "missing" | "expired" | "epoch_mismatch" | "after_ahead" };

type CursorRow = {
  session_id_hash?: string;
  login?: string;
  repo_id?: string;
  filter_version?: string;
  epoch?: string;
  max_issued_id?: string;
  updated_at?: number;
  expires_at?: number;
};

let database: DatabaseSync | undefined;
let stopCleanup: (() => void) | undefined;

function databasePath(): string {
  return process.env.WEB_SESSION_DB?.trim() || "/tmp/opengit-web-session.sqlite";
}

function hashSessionId(sessionId: string): string {
  return createHash("sha256").update(sessionId).digest("hex");
}

function filterVersion(key: EventCursorKey): string {
  return key.filterVersion ?? EVENT_CURSOR_FILTER_VERSION;
}

function parseId(value: string): bigint | null {
  if (value.length > 19 || !DECIMAL_ID.test(value)) return null;
  try {
    const parsed = BigInt(value);
    return parsed <= MAX_EVENT_ID ? parsed : null;
  } catch {
    return null;
  }
}

function expiry(now: number, sessionExpiresAt?: number): number {
  const idle = now + EVENT_CURSOR_IDLE_TTL_MS;
  return typeof sessionExpiresAt === "number" && Number.isFinite(sessionExpiresAt)
    ? Math.min(idle, sessionExpiresAt)
    : idle;
}

function cursorDatabase(): DatabaseSync {
  if (database) return database;
  const path = databasePath();
  if (process.env.NODE_ENV === "production" && !process.env.WEB_SESSION_DB?.trim()) {
    throw new Error("WEB_SESSION_DB is required in production.");
  }
  mkdirSync(dirname(resolve(path)), { recursive: true });
  const store = new DatabaseSync(path);
  try {
    store.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;");
    store.exec(`CREATE TABLE IF NOT EXISTS web_event_cursors (
      session_id_hash TEXT NOT NULL,
      login TEXT NOT NULL,
      repo_id TEXT NOT NULL,
      filter_version TEXT NOT NULL,
      epoch TEXT NOT NULL,
      max_issued_id TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      PRIMARY KEY (session_id_hash, login, repo_id, filter_version, epoch)
    )`);
    store.prepare("DELETE FROM web_event_cursors WHERE expires_at <= ?").run(Date.now());
    database = store;
  } catch (error) {
    store.close();
    throw error;
  }
  stopCleanup = platformTasks.every("event-cursors.expire", EVENT_CURSOR_CLEANUP_INTERVAL_MS, () => cleanupExpired(Date.now())).stop;
  return database;
}

function cleanupExpired(now: number): void {
  database?.prepare("DELETE FROM web_event_cursors WHERE expires_at <= ?").run(now);
}

function rowToCursor(row: CursorRow): EventCursor | null {
  if (
    typeof row.session_id_hash !== "string" || typeof row.login !== "string" ||
    typeof row.repo_id !== "string" || typeof row.filter_version !== "string" ||
    typeof row.epoch !== "string" || typeof row.max_issued_id !== "string" ||
    typeof row.updated_at !== "number" || typeof row.expires_at !== "number"
  ) return null;
  if (parseId(row.max_issued_id) === null) return null;
  return {
    sessionIdHash: row.session_id_hash,
    login: row.login,
    repoId: row.repo_id,
    filterVersion: row.filter_version,
    epoch: row.epoch,
    maxIssuedId: row.max_issued_id,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at,
  };
}

function exactRow(key: EventCursorKey): EventCursor | null {
  const row = cursorDatabase().prepare(`SELECT session_id_hash, login, repo_id,
    filter_version, epoch, max_issued_id, updated_at, expires_at
    FROM web_event_cursors
    WHERE session_id_hash = ? AND login = ? AND repo_id = ? AND filter_version = ? AND epoch = ?`).get(
    hashSessionId(key.sessionId), key.login, key.repoId, filterVersion(key), key.epoch,
  ) as CursorRow | undefined;
  return row ? rowToCursor(row) : null;
}

/**
 * Validate a reconnect cursor against the session, repository, filter and
 * epoch binding. A missing row with another epoch is reported distinctly so
 * callers can request a snapshot instead of replaying across generations.
 */
export function validateEventCursor(key: EventCursorKey, after: bigint, now = Date.now()): EventCursorValidation {
  if (after < BigInt(0) || after > MAX_EVENT_ID) return { ok: false, reason: "after_ahead" };
  const store = cursorDatabase();
  cleanupExpired(now);
  const exact = exactRow(key);
  if (exact) {
    if (exact.expiresAt <= now) {
      store.prepare(`DELETE FROM web_event_cursors WHERE session_id_hash = ? AND login = ? AND repo_id = ? AND filter_version = ? AND epoch = ?`).run(
        exact.sessionIdHash, exact.login, exact.repoId, exact.filterVersion, exact.epoch,
      );
      return { ok: false, reason: "expired" };
    }
    const max = parseId(exact.maxIssuedId);
    if (max === null || after > max) return { ok: false, reason: "after_ahead" };
    const expiresAt = expiry(now, key.sessionExpiresAt);
    store.prepare(`UPDATE web_event_cursors SET updated_at = ?, expires_at = ?
      WHERE session_id_hash = ? AND login = ? AND repo_id = ? AND filter_version = ? AND epoch = ?`).run(
      now, expiresAt, exact.sessionIdHash, exact.login, exact.repoId, exact.filterVersion, exact.epoch,
    );
    return { ok: true, cursor: { ...exact, updatedAt: now, expiresAt } };
  }
  const other = store.prepare(`SELECT 1 AS present FROM web_event_cursors
    WHERE session_id_hash = ? AND login = ? AND repo_id = ? AND filter_version = ? LIMIT 1`).get(
    hashSessionId(key.sessionId), key.login, key.repoId, filterVersion(key),
  ) as { present?: number } | undefined;
  return { ok: false, reason: other?.present ? "epoch_mismatch" : "missing" };
}

/**
 * Record an upstream-issued event ID. The SQL upsert compares canonical
 * decimal strings by length and lexicographic order, so an older page or a
 * second tab can refresh expiry without lowering max_issued_id.
 */
export function recordIssuedEvent(key: EventCursorKey, eventId: string, now = Date.now()): EventCursor {
  const parsed = parseId(eventId);
  if (parsed === null) throw new Error("Event ID is outside the non-negative int64 range.");
  const id = parsed.toString(10);
  const db = cursorDatabase();
  const expiresAt = expiry(now, key.sessionExpiresAt);
  const hash = hashSessionId(key.sessionId);
  const version = filterVersion(key);
  db.prepare(`INSERT INTO web_event_cursors
    (session_id_hash, login, repo_id, filter_version, epoch, max_issued_id, updated_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (session_id_hash, login, repo_id, filter_version, epoch) DO UPDATE SET
      max_issued_id = CASE
        WHEN length(web_event_cursors.max_issued_id) > length(excluded.max_issued_id)
          OR (length(web_event_cursors.max_issued_id) = length(excluded.max_issued_id)
            AND web_event_cursors.max_issued_id > excluded.max_issued_id)
        THEN web_event_cursors.max_issued_id ELSE excluded.max_issued_id END,
      updated_at = excluded.updated_at,
      expires_at = excluded.expires_at`).run(
    hash, key.login, key.repoId, version, key.epoch, id, now, expiresAt,
  );
  const result = exactRow(key);
  if (!result) throw new Error("Unable to persist event cursor.");
  return result;
}

export function recordIssuedEvents(key: EventCursorKey, eventIds: string[], now = Date.now()): EventCursor | null {
  // 先校验完整页面，避免无效页面部分推进游标。数据库只保存最大签发 ID。
  let highest: bigint | null = null;
  for (const id of eventIds) {
    const parsed = parseId(id);
    if (parsed === null) throw new Error("Event ID is outside the non-negative int64 range.");
    if (highest === null || parsed > highest) highest = parsed;
  }
  return highest === null ? null : recordIssuedEvent(key, highest.toString(), now);
}

/** Refresh idle expiry for an established cursor without advancing it. */
export function touchEventCursor(key: EventCursorKey, now = Date.now()): EventCursor | null {
  const current = exactRow(key);
  if (!current || current.expiresAt <= now) return null;
  const expiresAt = expiry(now, key.sessionExpiresAt);
  cursorDatabase().prepare(`UPDATE web_event_cursors SET updated_at = ?, expires_at = ?
    WHERE session_id_hash = ? AND login = ? AND repo_id = ? AND filter_version = ? AND epoch = ?`).run(
    now, expiresAt, current.sessionIdHash, current.login,
    current.repoId, current.filterVersion, current.epoch,
  );
  return { ...current, updatedAt: now, expiresAt };
}

export function deleteEventCursorsForLogin(login: string): void {
  cursorDatabase().prepare("DELETE FROM web_event_cursors WHERE login = ?").run(login);
}

/** Remove every cursor associated with an opaque session ID. */
export function deleteEventCursorsForSession(sessionId: string): void {
  cursorDatabase().prepare("DELETE FROM web_event_cursors WHERE session_id_hash = ?").run(hashSessionId(sessionId));
}

/** Remove cursors for one repository while preserving other repositories. */
export function deleteEventCursorsForRepository(sessionId: string, login: string, repoId: string): void {
  cursorDatabase().prepare("DELETE FROM web_event_cursors WHERE session_id_hash = ? AND login = ? AND repo_id = ?").run(
    hashSessionId(sessionId), login, repoId,
  );
}

/** Test and maintenance helper. It is intentionally server-only. */
export function closeEventCursorStoreForTests(): void {
  stopCleanup?.();
  stopCleanup = undefined;
  database?.close();
  database = undefined;
}
