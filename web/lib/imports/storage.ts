/**
 * [INPUT]: 独立 Web 数据目录、当前上游实例和个人账号。
 * [OUTPUT]: 导入请求摘要、任务和租约、本人终态通知、旧任务恢复入口、加密第三方令牌及删号清理。
 * [POS]: 任务进入终态时同一事务写入收件箱，通知随任务清理。密文绑定账号、平台、实例、标签、凭证 ID 和版本，兼容旧版绑定。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { terminalStates, type ImportOutcome } from "./stages";
import { isCanonicalInstance, isProvider, legacyProvider, type Instance, type Provider } from "./source";

export type Credential = Instance & { id: string; label: string; version: number };
const terminalStatesSql = `('${terminalStates.join("','")}')`;
export const activeImportSql = `json_extract(state,'$.state') NOT IN ${terminalStatesSql}`;
export type ImportNotice = {
  id: string; job: string; owner: string; name: string;
  state: ImportOutcome; updated: number; read: boolean;
};
export const randomId = () => randomBytes(16).toString("hex");
export const isId = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{32}$/.test(value);

let store: DatabaseSync | undefined;

export function database() {
  if (store) return store;
  const path = process.env.WEB_IMPORT_DB?.trim() || (process.env.WEB_SESSION_DB?.trim() ? process.env.WEB_SESSION_DB.trim() + ".imports" : "");
  if (!path) throw new Error("Missing private import storage");
  mkdirSync(dirname(resolve(path)), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON; PRAGMA foreign_keys=ON;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS source_tokens(
        id TEXT PRIMARY KEY, account TEXT NOT NULL, instance TEXT NOT NULL, label TEXT NOT NULL,
        version INTEGER NOT NULL, secret BLOB NOT NULL, provider TEXT, UNIQUE(account,instance,label));
      CREATE TABLE IF NOT EXISTS imports(
        id TEXT PRIMARY KEY, account TEXT NOT NULL, request_key TEXT NOT NULL, digest TEXT NOT NULL,
        revision INTEGER NOT NULL, lease INTEGER NOT NULL, updated INTEGER NOT NULL, state TEXT NOT NULL,
        UNIQUE(account,request_key));
      CREATE INDEX IF NOT EXISTS import_list ON imports(account,updated);
      CREATE INDEX IF NOT EXISTS import_active ON imports(account,updated) WHERE ${activeImportSql};
      CREATE INDEX IF NOT EXISTS import_queued ON imports(updated) WHERE json_extract(state,'$.state')='queued';
      CREATE INDEX IF NOT EXISTS import_ready ON imports(updated) WHERE json_extract(state,'$.state')='ready';
      CREATE INDEX IF NOT EXISTS import_lease ON imports(lease,updated);
      CREATE TABLE IF NOT EXISTS import_actions(
        account TEXT NOT NULL, request_key TEXT NOT NULL, job TEXT NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
        digest TEXT NOT NULL, PRIMARY KEY(account,request_key));
      CREATE TABLE IF NOT EXISTS import_notifications(
        id INTEGER PRIMARY KEY AUTOINCREMENT, account TEXT NOT NULL, job TEXT NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL, owner TEXT NOT NULL, name TEXT NOT NULL, state TEXT NOT NULL,
        updated INTEGER NOT NULL, seen INTEGER NOT NULL DEFAULT 0, UNIQUE(job,revision));
      CREATE INDEX IF NOT EXISTS import_inbox ON import_notifications(account,id);
      CREATE TRIGGER IF NOT EXISTS import_completed AFTER UPDATE OF state ON imports
        WHEN json_extract(NEW.state,'$.state') IN ${terminalStatesSql}
         AND json_extract(OLD.state,'$.state') NOT IN ${terminalStatesSql}
      BEGIN
        INSERT INTO import_notifications(account,job,revision,owner,name,state,updated)
        VALUES(NEW.account,NEW.id,NEW.revision,json_extract(NEW.state,'$.owner'),json_extract(NEW.state,'$.name'),
          json_extract(NEW.state,'$.state'),NEW.updated);
      END;`);
    if (!db.prepare("PRAGMA table_info(source_tokens)").all().some(column => column.name === "provider")) {
      db.exec("ALTER TABLE source_tokens ADD COLUMN provider TEXT");
    }
    db.exec("CREATE TABLE IF NOT EXISTS import_migrations(name TEXT PRIMARY KEY, applied INTEGER NOT NULL)");
    const migrateOnce = (name: string, migrate: (database: DatabaseSync) => void) => {
      if (db.prepare("SELECT 1 FROM import_migrations WHERE name=?").get(name)) return;
      migrate(db);
      db.prepare("INSERT INTO import_migrations(name,applied) VALUES(?,1)").run(name);
    };
    migrateOnce("provider-v1", normalizeLegacyCredentials);
    migrateOnce("import-state-v1", normalizeLegacyImports);
    // 旧版在导入页提供重试。只为仍需本人处理的任务保留入口，不增加未读数量。
    migrateOnce("import-inbox-v1", database => {
      database.exec(`INSERT INTO import_notifications(account,job,revision,owner,name,state,updated,seen)
        SELECT account,id,revision,json_extract(state,'$.owner'),json_extract(state,'$.name'),json_extract(state,'$.state'),updated,1
        FROM imports WHERE json_extract(state,'$.state') IN ('failed','unknown') ORDER BY updated,id`);
    });
    db.exec("COMMIT");
    store = db;
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function atomic<T>(fn: (db: DatabaseSync) => T) {
  const db = database();
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn(db);
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function vaultKey() {
  const key = (process.env.WEB_CREDENTIAL_KEY || process.env.WEB_SESSION_KEY)?.trim();
  if (!key || !/^[A-Za-z0-9+/]{43}=$/.test(key)) throw new Error("Missing credential storage key");
  return createHmac("sha256", Buffer.from(key, "base64")).update("opengit/source-token/v1").digest();
}

export function account(login: string) {
  const target = process.env.OPENGIT_GRPC_TARGET?.trim();
  if (!target) throw new Error("Missing upstream");
  return JSON.stringify([target, process.env.OPENGIT_GRPC_SERVER_NAME || "", login]);
}

function binding(user: string, row: Credential) {
  const fields = [user, row.id, row.instance, row.label, row.version];
  fields.push(row.provider);
  return Buffer.from(JSON.stringify(fields));
}

function legacyBinding(user: string, row: Omit<Credential, "provider">) {
  return Buffer.from(JSON.stringify([user, row.id, row.instance, row.label, row.version]));
}

function normalizeLegacyCredentials(db: DatabaseSync) {
  const rows = db.prepare("SELECT id,account,instance,label,version,secret FROM source_tokens WHERE provider IS NULL").all() as {
    id: string; account: string; instance: string; label: string; version: number; secret: Uint8Array;
  }[];
  for (const row of rows) {
    const provider = legacyProvider(row.instance);
    const bytes = Buffer.from(row.secret);
    if (bytes.length < 28) throw new Error("Invalid legacy import credential");
    const legacy = { id: row.id, instance: row.instance, label: row.label, version: row.version };
    const decipher = createDecipheriv("aes-256-gcm", vaultKey(), bytes.subarray(0, 12));
    decipher.setAAD(legacyBinding(row.account, legacy));
    decipher.setAuthTag(bytes.subarray(12, 28));
    const token = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
    const next = { ...legacy, provider };
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", vaultKey(), iv);
    cipher.setAAD(binding(row.account, next));
    const encrypted = Buffer.concat([cipher.update(token), cipher.final()]);
    db.prepare("UPDATE source_tokens SET provider=?,secret=? WHERE id=? AND provider IS NULL")
      .run(provider, Buffer.concat([iv, cipher.getAuthTag(), encrypted]), row.id);
  }
}

/** Stable digest for persisted repository import requests. */
export function importRequestDigest(input: {
  instance: string; provider: Provider; source: string; name: string; owner: string;
  branch: string; history: boolean; credentialId: string;
}) {
  return createHash("sha256").update(JSON.stringify({
    instance: input.instance,
    provider: input.provider,
    source: input.source,
    name: input.name,
    owner: input.owner,
    branch: input.branch,
    history: input.history,
    credentialId: input.credentialId,
  })).digest("hex") as string;
}

function normalizeLegacyImports(db: DatabaseSync) {
  const rows = db.prepare("SELECT id,state FROM imports").all() as { id: string; state: string }[];
  for (const row of rows) {
    const state = JSON.parse(row.state) as Record<string, unknown>;
    const provider = isProvider(state.provider) ? state.provider : legacyProvider(String(state.instance));
    const normalized = { ...state, provider };
    const required = ["instance", "source", "name", "owner", "branch", "history", "credentialId"];
    if (!required.every(key => key in normalized)) throw new Error("Invalid import task state");
    db.prepare("UPDATE imports SET state=?,digest=? WHERE id=?")
      .run(JSON.stringify(normalized), importRequestDigest(normalized as {
        instance: string; provider: Provider; source: string; name: string; owner: string;
        branch: string; history: boolean; credentialId: string;
      }), row.id);
  }
}

export function credentials(user: string) {
  return database().prepare("SELECT id,label,instance,provider,version FROM source_tokens WHERE account=? ORDER BY instance,label")
    .all(user).map(row => ({ ...row })) as Credential[];
}

export function saveCredential(user: string, row: Credential, token: string): boolean {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", vaultKey(), iv);
  const version = row.version + 1;
  cipher.setAAD(binding(user, { ...row, version }));
  const bytes = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  const secret = Buffer.concat([iv, cipher.getAuthTag(), bytes]);
  const db = database();
  if (row.version) {
    return db.prepare(`UPDATE source_tokens SET secret=?, version=?, provider=?
      WHERE id=? AND account=? AND instance=? AND label=? AND version=? AND provider=?`)
      .run(secret, version, row.provider, row.id, user, row.instance, row.label, row.version, row.provider).changes === 1;
  }
  return db.prepare(`INSERT OR IGNORE INTO source_tokens(id,account,instance,label,version,secret,provider)
    SELECT ?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM source_tokens WHERE account=?) < 64`)
    .run(row.id, user, row.instance, row.label, version, secret, row.provider, user).changes === 1;
}

export function removeCredential(user: string, id: string, version: number) {
  return database().prepare("DELETE FROM source_tokens WHERE id=? AND account=? AND version=?").run(id, user, version).changes === 1;
}

export function removeAccountImports(user: string) {
  atomic(db => {
    db.prepare("DELETE FROM source_tokens WHERE account=?").run(user);
    db.prepare("DELETE FROM imports WHERE account=?").run(user);
  });
}

export function importNotices(user: string, unread: boolean, before: string, limit: number): ImportNotice[] {
  const rows = database().prepare(`SELECT 'import:' || n.id AS id,job,owner,name,state,updated,seen
    FROM import_notifications n WHERE account=? ${unread ? "AND seen=0" : ""} ${before === "0" ? "" : "AND n.id<?"}
    ORDER BY n.id DESC LIMIT ?`).all(user, ...(before === "0" ? [] : [before]), limit);
  return rows.map(({ seen, ...notice }) => ({ ...notice, read: Boolean(seen) })) as ImportNotice[];
}

export function markImportRead(user: string, id: string) {
  if (id === "0") {
    database().prepare("UPDATE import_notifications SET seen=1 WHERE account=? AND seen=0").run(user);
  } else if (/^import:[1-9]\d*$/.test(id)) {
    database().prepare("UPDATE import_notifications SET seen=1 WHERE account=? AND id=?").run(user, id.slice("import:".length));
  }
}

export function sourceToken(user: string, id: string, { instance, provider }: Instance) {
  if (!id) return "";
  if (!isCanonicalInstance({ instance, provider })) throw new Error("Invalid source instance");
  const row = database().prepare("SELECT id,instance,provider,label,version,secret FROM source_tokens WHERE account=? AND id=? AND instance=? AND provider=?")
    .get(user, id, instance, provider) as (Credential & { secret: Uint8Array }) | undefined;
  if (!row) throw new Error("Missing source credential");
  const bytes = row.secret;
  const cipher = createDecipheriv("aes-256-gcm", vaultKey(), bytes.subarray(0, 12));
  cipher.setAAD(binding(user, row));
  cipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString("utf8");
}
