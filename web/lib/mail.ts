/**
 * [INPUT]: 实例邮件配置和本人通知偏好的上游响应。
 * [OUTPUT]: 系统发信配置白名单与个人收件状态，永不向页面和 API 返回密码或验证码。
 * [POS]: 管理员和个人邮件设置的服务端投影。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { RpcValue } from "@/lib/api/opengit";

export type MailSecurity = "tls" | "starttls" | "local";
export type MailSettings = {
  enabled: boolean;
  host: string;
  port: number;
  security: MailSecurity;
  username: string;
  sender: string;
  hasPassword: boolean;
};
export type EmailPreferences = { email: string; enabled: boolean; verified: boolean; available: boolean };

export function mailSecurity(value: unknown): value is MailSecurity {
  return value === "tls" || value === "starttls" || value === "local";
}

export function projectMailSettings(value: RpcValue): MailSettings {
  const { enabled, host, security, username, sender, hasPassword } = value;
  const port = Number(value.port);
  if (typeof enabled !== "boolean" || typeof host !== "string" || !mailSecurity(security) ||
    typeof username !== "string" || typeof sender !== "string" || typeof hasPassword !== "boolean" ||
    !Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid mail settings.");
  return { enabled, host, port, security, username, sender, hasPassword };
}

export function projectEmailPreferences(value: RpcValue): EmailPreferences {
  const { email, enabled, verified, available } = value;
  if (typeof email !== "string" || typeof enabled !== "boolean" || typeof verified !== "boolean" ||
    typeof available !== "boolean") throw new Error("Invalid email preferences.");
  return { email, enabled, verified, available };
}
