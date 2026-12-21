/**
 * [INPUT]: 服务端 Webhook 与最近投递记录。
 * [OUTPUT]: 严格白名单投影，保留 int64 十进制字符串，排除密钥与原始错误。
 * [POS]: 仓库设置页和显式 Webhook BFF 的只读数据契约。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
type RecordValue = Record<string, unknown>;

function int64(value: unknown): string {
  if (typeof value !== "string" || !/^(?:0|[1-9]\d{0,18})$/.test(value) || BigInt(value) > BigInt("9223372036854775807")) {
    throw new Error("Invalid webhook integer.");
  }
  return value;
}

function projectDelivery(value: RecordValue) {
  const { status } = value;
  if (status !== "pending" && status !== "retrying" && status !== "success" && status !== "failed") {
    throw new Error("Invalid delivery status.");
  }
  return {
    event: int64(value.event),
    action: String(value.action),
    status,
    attempts: int64(value.attempts),
    httpStatus: int64(value.httpStatus),
    updated: int64(value.updated),
    nextAttempt: int64(value.nextAttempt),
    error: typeof value.error === "string" && /^[a-zA-Z0-9_.-]{1,64}$/.test(value.error) ? value.error : "",
  };
}

export function projectWebhook(value: RecordValue) {
  if (!Array.isArray(value.events) || !Array.isArray(value.deliveries)) throw new Error("Invalid webhook.");
  return {
    repo: String(value.repo),
    id: String(value.id),
    version: int64(value.version),
    url: String(value.url),
    events: value.events.map(String),
    active: value.active === true,
    needsSecret: value.needsSecret === true,
    deliveries: value.deliveries.map(projectDelivery),
  };
}

export type Webhook = ReturnType<typeof projectWebhook>;
