/**
 * [INPUT]: 实例管理员提交的 Web 入口、导入来源策略及读取时版本，Web 本机环境和会话数据库。
 * [OUTPUT]: 带操作人与时间的不可覆盖版本、启动时采用的入口与加载失败后的就绪重试和每次发起导入前读取的来源限制。
 * [POS]: Web 配置只控制同源、克隆链接和来源许可，不改内部请求地址，响应不含凭据或路径。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { sessionDatabase } from "../auth/session";
import { activeOrigins, appliedOrigins, applyOrigins, emptyOrigins, originsReady, publicOrigin } from "../opengit/clone-urls";
import type { WebDeployment, WebDeploymentInput } from "./deployment";

function origin(value: unknown, kind: "web" | "http" | "ssh" | "source"): string {
  if (value === "" && kind !== "source") return "";
  if (typeof value !== "string" || value.length > 512 || /[\x00-\x20\x7f]|:\/?$/.test(value)) throw new Error("INVALID");
  const url = publicOrigin(value, kind === "ssh");
  if (!url || url.hostname.length > 253) throw new Error("INVALID");
  const labels = url.hostname.replace(/\.$/, "").split(".");
  if (!url.hostname.startsWith("[") && !labels.every(label => /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/i.test(label))) {
    throw new Error("INVALID");
  }
  if (kind === "web" && url.protocol === "http:" &&
    !["localhost", "[::1]"].includes(url.hostname) && !/^127\.\d+\.\d+\.\d+$/.test(url.hostname)) throw new Error("INVALID");
  return kind === "ssh" ? `ssh://${url.host}` : url.origin;
}

function validated(input: WebDeploymentInput): WebDeploymentInput {
  if (!input || typeof input.revision !== "string" || !/^(0|[1-9]\d{0,18})$/.test(input.revision)
    || BigInt(input.revision) > BigInt("9223372036854775807") || typeof input.restrictImports !== "boolean"
    || !Array.isArray(input.importOrigins) || input.importOrigins.length > 32) throw new Error("INVALID");
  return {
    revision: input.revision, restrictImports: input.restrictImports,
    importOrigins: [...new Set(input.importOrigins.map(value => origin(value, "source")))],
    webOrigin: origin(input.webOrigin, "web"), gitHttpOrigin: origin(input.gitHttpOrigin, "http"),
    gitSshOrigin: origin(input.gitSshOrigin, "ssh"),
  };
}

function saved(timeout?: number): WebDeploymentInput {
  const row = sessionDatabase(timeout).prepare("SELECT CAST(revision AS TEXT) AS rev, settings FROM web_deployment ORDER BY revision DESC LIMIT 1").get();
  if (!row) return { revision: "0", restrictImports: false, importOrigins: [], ...emptyOrigins };
  return validated({ ...JSON.parse(String(row.settings)), revision: row.rev });
}

const disabled = () => process.env.WEB_DEPLOYMENT_IGNORE_ORIGINS === "1";

export function startWebDeployment() {
  applyOrigins(disabled() ? emptyOrigins : saved(250));
}

// 冷启动时会话卷可能暂不可读。只重试尚未加载的启动快照，不能提前应用待重启的变更。
export function ensureWebDeployment(): boolean {
  if (originsReady()) return true;
  try { startWebDeployment(); return true; }
  catch { return false; }
}

export function readWebDeployment(): WebDeployment {
  return {
    ...saved(), active: activeOrigins(), applied: appliedOrigins(), overridesDisabled: disabled(),
    sessionKeyConfigured: !!(process.env.WEB_SESSION_KEY?.trim() || process.env.WEB_SESSION_KEY_FILE?.trim()),
    importsEnabled: !!process.env.WEB_IMPORT_SOCKET?.trim(),
  };
}

export function saveWebDeployment(input: WebDeploymentInput, actor: string): WebDeployment {
  const { revision, ...settings } = validated(input);
  if (revision === "9223372036854775807") throw new Error("INVALID");
  // 在单个 SQLite 写语句内比较版本并追加审计记录，并发提交只有一个能成功。
  const result = sessionDatabase().prepare(`INSERT INTO web_deployment(actor,updated_at,settings)
    SELECT ?,?,? WHERE COALESCE((SELECT MAX(revision) FROM web_deployment),0)=?`)
    .run(actor, Date.now(), JSON.stringify(settings), BigInt(revision));
  if (result.changes !== 1) throw new Error("STALE");
  return readWebDeployment();
}

// 按凭证绑定的实例匹配。GitHub.com 的 API 与既有 LFS 下载地址仍按平台专用规则校验。
export function importAllowed(instance: string): boolean {
  const { restrictImports, importOrigins } = saved();
  return !restrictImports || importOrigins.includes(new URL(instance).origin);
}
