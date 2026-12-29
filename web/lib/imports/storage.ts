/**
 * [INPUT]: 独立 Web 数据目录、当前上游实例和个人账号。
 * [OUTPUT]: 本地导入任务、全局排队与租约索引和加密第三方令牌的持久存储。
 * [POS]: 读取前核对实例授权。密文绑定账号、平台、实例、标签、凭证 ID 和版本，兼容旧版绑定。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { instanceAllowed } from "./instances";
import { legacyProvider, type Instance } from "./source";

export type Credential = Instance & { id: string; label: string; version: number };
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
    db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS source_tokens(
        id TEXT PRIMARY KEY, account TEXT NOT NULL, instance TEXT NOT NULL, label TEXT NOT NULL,
        version INTEGER NOT NULL, secret BLOB NOT NULL, provider TEXT, UNIQUE(account,instance,label));
      CREATE TABLE IF NOT EXISTS imports(
        id TEXT PRIMARY KEY, account TEXT NOT NULL, request_key TEXT NOT NULL, digest TEXT NOT NULL,
        revision INTEGER NOT NULL, lease INTEGER NOT NULL, updated INTEGER NOT NULL, state TEXT NOT NULL,
        UNIQUE(account,request_key));
      CREATE INDEX IF NOT EXISTS import_list ON imports(account,updated);
      CREATE INDEX IF NOT EXISTS import_queued ON imports(updated) WHERE json_extract(state,'$.state')='queued';
      CREATE INDEX IF NOT EXISTS import_ready ON imports(updated) WHERE json_extract(state,'$.state')='ready';
      CREATE INDEX IF NOT EXISTS import_lease ON imports(lease,updated);
      CREATE TABLE IF NOT EXISTS import_actions(
        account TEXT NOT NULL, request_key TEXT NOT NULL, job TEXT NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
        digest TEXT NOT NULL, PRIMARY KEY(account,request_key));`);
    // NULL 表示旧版密文，首次重新保存时才改用含平台的绑定。
    if (!db.prepare("PRAGMA table_info(source_tokens)").all().some(column => column.name === "provider")) {
      db.exec("ALTER TABLE source_tokens ADD COLUMN provider TEXT");
    }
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

function binding(user: string, row: Credential, legacy = false) {
  const fields = [user, row.id, row.instance, row.label, row.version];
  if (!legacy) fields.push(row.provider);
  return Buffer.from(JSON.stringify(fields));
}

export function credentials(user: string) {
  return database().prepare("SELECT id,label,instance,provider,version FROM source_tokens WHERE account=? ORDER BY instance,label")
    .all(user).map(row => ({ ...row, provider: row.provider ?? legacyProvider(String(row.instance)) })) as Credential[];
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
      WHERE id=? AND account=? AND instance=? AND label=? AND version=? AND COALESCE(provider,?)=?`)
      .run(secret, version, row.provider, row.id, user, row.instance, row.label, row.version, legacyProvider(row.instance), row.provider).changes === 1;
  }
  return db.prepare(`INSERT OR IGNORE INTO source_tokens(id,account,instance,label,version,secret,provider)
    SELECT ?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM source_tokens WHERE account=?) < 64`)
    .run(row.id, user, row.instance, row.label, version, secret, row.provider, user).changes === 1;
}

export function removeCredential(user: string, id: string, version: number) {
  return database().prepare("DELETE FROM source_tokens WHERE id=? AND account=? AND version=?").run(id, user, version).changes === 1;
}

export function sourceToken(user: string, id: string, { instance, provider }: Instance) {
  if (!id) return "";
  if (!instanceAllowed({ instance, provider })) throw new Error("Source disabled");
  const row = database().prepare("SELECT id,instance,provider,label,version,secret FROM source_tokens WHERE account=? AND id=? AND instance=?")
    .get(user, id, instance) as (Omit<Credential, "provider"> & { provider: Credential["provider"] | null; secret: Uint8Array }) | undefined;
  if (!row || (row.provider ?? legacyProvider(instance)) !== provider) throw new Error("Missing source credential");
  const bytes = row.secret;
  const cipher = createDecipheriv("aes-256-gcm", vaultKey(), bytes.subarray(0, 12));
  cipher.setAAD(binding(user, { ...row, provider }, row.provider === null));
  cipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString("utf8");
}
