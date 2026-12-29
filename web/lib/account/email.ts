/**
 * [INPUT]: 注册、登录和个人设置中的邮箱输入与本人邮箱 RPC 响应。
 * [OUTPUT]: 规范化的账号邮箱及只含地址和占位标记的私有投影。
 * [POS]: 浏览器和 BFF 共享格式校验，唯一性与提交归属由核心服务判定。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export type AccountEmail = { email: string; placeholder: boolean };

const placeholderPattern = /^[a-f0-9]{32}@users\.invalid$/i;

export function accountEmail(value: unknown, mode: "login" | "save" = "save"): string | null {
  if (typeof value !== "string" || /\p{Cc}/u.test(value)) return null;
  const email = value.trim();
  if (email.length > 254 || !/^[!-~]+$/.test(email)) return null;
  if (mode === "login" && placeholderPattern.test(email)) return email.toLowerCase();
  const [local, domain, ...extra] = email.toLowerCase().split("@");
  if (extra.length || !local || !domain || local.length > 64 || local.startsWith(".") || local.endsWith(".")
    || local.includes("..") || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)) return null;
  const labels = domain.split(".");
  if (labels.length < 2 || labels.at(-1) === "invalid" || !labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
  return email.toLowerCase();
}

export function projectAccountEmail(value: Record<string, unknown>): AccountEmail {
  const { email, placeholder } = value;
  if (typeof email !== "string" || typeof placeholder !== "boolean" ||
      (placeholder ? !placeholderPattern.test(email) : accountEmail(email) !== email)) {
    throw new Error("Invalid account email.");
  }
  return { email, placeholder };
}
