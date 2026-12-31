/**
 * [INPUT]: 临时 SQLite、真实写锁与生产事件游标存储实现。
 * [OUTPUT]: 按页签发游标、冷初始化失败后释放连接并在锁释放后恢复游标签发与确认的回归。
 * [POS]: 服务端存储故障测试，不接触真实会话或已有数据库。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import { closeEventCursorStoreForTests, recordIssuedEvent, recordIssuedEvents, validateEventCursor } from "../lib/events/cursor-store";

test("retries cursor schema initialization after a cold database write lock is released", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "opengit-cursor-lock-"));
  const previous = process.env.WEB_SESSION_DB;
  process.env.WEB_SESSION_DB = path.join(directory, "session.sqlite");
  closeEventCursorStoreForTests();
  const lock = new DatabaseSync(process.env.WEB_SESSION_DB);
  const key = { sessionId: "a".repeat(64), login: "reader", repoId: "b".repeat(32), epoch: "cold-lock-test" };
  try {
    lock.exec("BEGIN IMMEDIATE");
    expect(() => recordIssuedEvent(key, "1")).toThrow(/locked|busy/i);
    expect(lock.prepare("SELECT name FROM sqlite_master WHERE name='web_event_cursors'").get()).toBeUndefined();
    lock.exec("ROLLBACK");
    expect(recordIssuedEvent(key, "1").maxIssuedId).toBe("1");
    expect(validateEventCursor(key, BigInt(1)).ok).toBe(true);
    expect(lock.prepare("SELECT name FROM sqlite_master WHERE name='web_event_cursors'").get()?.name).toBe("web_event_cursors");
  } finally {
    try { lock.exec("ROLLBACK"); } catch { /* 测试已释放事务。 */ }
    closeEventCursorStoreForTests();
    lock.close();
    if (previous === undefined) delete process.env.WEB_SESSION_DB;
    else process.env.WEB_SESSION_DB = previous;
    rmSync(directory, { recursive: true, force: true });
  }
});

test("writes a validated page once and never moves a session cursor backwards", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "opengit-cursor-page-"));
  const previous = process.env.WEB_SESSION_DB;
  process.env.WEB_SESSION_DB = path.join(directory, "session.sqlite");
  closeEventCursorStoreForTests();
  const db = new DatabaseSync(process.env.WEB_SESSION_DB);
  const key = { sessionId: "a".repeat(64), login: "reader", repoId: "b".repeat(32), epoch: "history" };
  try {
    expect(recordIssuedEvent(key, "0").maxIssuedId).toBe("0");
    db.exec(`CREATE TABLE write_count (id INTEGER PRIMARY KEY);
      CREATE TRIGGER cursor_written AFTER UPDATE ON web_event_cursors BEGIN INSERT INTO write_count VALUES(NULL); END;`);
    const ids = Array.from({ length: 200 }, (_, i) => String(BigInt("9007199254740992") + BigInt(i)));
    expect(recordIssuedEvents(key, ids)?.maxIssuedId).toEqual(ids.at(-1));
    expect(db.prepare("SELECT COUNT(*) AS n FROM write_count").get()?.n).toBe(1);
    expect(recordIssuedEvents(key, [])).toBeNull();
    expect(() => recordIssuedEvents(key, ["9223372036854775807", "invalid"])).toThrow();
    expect(db.prepare("SELECT COUNT(*) AS n FROM write_count").get()?.n).toBe(1);
    expect(recordIssuedEvents(key, ["1", "2"])?.maxIssuedId).toEqual(ids.at(-1));
    expect(recordIssuedEvents(key, ["9223372036854775807", "3"])?.maxIssuedId).toBe("9223372036854775807");
  } finally {
    db.close();
    closeEventCursorStoreForTests();
    if (previous === undefined) delete process.env.WEB_SESSION_DB;
    else process.env.WEB_SESSION_DB = previous;
    rmSync(directory, { recursive: true, force: true });
  }
});
