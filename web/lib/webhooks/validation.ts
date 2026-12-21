/**
 * [INPUT]: Webhook 表单字段与不受信任的同源 JSON。
 * [OUTPUT]: 地址格式、签名密钥字节数、事件和版本校验。
 * [POS]: 浏览器与 BFF 共享的输入边界，公网解析与回环测试放行由 OpenGit 服务裁定。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
const bytes = (value: string) => new TextEncoder().encode(value).length;

export function validTarget(value: unknown): value is string {
  if (typeof value !== "string" || bytes(value) > 2048 || /[\s\\?#\x00-\x1f\x7f-\x9f]/.test(value)) return false;
  const authority = /^https?:\/\/([^/]+)/i.exec(value)?.[1];
  if (!authority || authority.includes("@")) return false;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.port === "0" || url.href.length > 2048) return false;
    return url.protocol === "https:" || url.hostname === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(url.hostname);
  } catch {
    return false;
  }
}

export function validSecret(value: unknown, editing: boolean): value is string {
  if (typeof value !== "string") return false;
  const length = bytes(value);
  return (editing && value === "") || (length >= 16 && length <= 1024);
}

export function validEvents(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 32 &&
    value.every(action => typeof action === "string" && /^[A-Za-z0-9_.-]{1,128}$/.test(action));
}

export function validKey(body: Record<string, unknown>) {
  return typeof body.id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(body.id) &&
    typeof body.version === "string" && /^[1-9]\d{0,18}$/.test(body.version) && BigInt(body.version) <= BigInt("9223372036854775807");
}
