/**
 * [INPUT]: 本人会话和 OpenGit 的 SshKey 或带使用情况的 DeployKey。
 * [OUTPUT]: 个人密钥 ID、标题、指纹和 Unix 秒时间，超出 Web 日期范围的到期时间投影为 null。
 * [POS]: 个人 SSH 密钥页面和 BFF 共用的服务端读取与投影。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { openGitClient } from "@/lib/opengit/grpc";
import { maxSshExpiry } from "./ssh-key-validation";

export type PersonalSshKey = {
  id: string;
  title: string;
  fingerprint: string;
  created: number;
  lastUsed: number;
  expires: number | null;
};

export function validSshKeyId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
}

function seconds(value: unknown): number {
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,15})$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new Error("Invalid SSH key timestamp.");
  }
  return Number(value);
}

export function projectSshKey(value: Record<string, unknown>): PersonalSshKey {
  const { id, title, fingerprint, created, lastUsed = "0", expires = "0", repo = "" } = value;
  if (!validSshKeyId(id) || repo !== "" || typeof title !== "string" || !title.trim() ||
    typeof fingerprint !== "string" || !/^SHA256:[A-Za-z0-9+/]{43}$/.test(fingerprint)) {
    throw new Error("Invalid personal SSH key.");
  }
  // CLI 可以写入完整的非负 int64。超出日期上限仍应能查看和撤销，不将它与永不过期的 0 混淆。
  if (typeof expires !== "string" || !/^(0|[1-9]\d{0,18})$/.test(expires) || BigInt(expires) > BigInt("9223372036854775807")) {
    throw new Error("Invalid SSH key expiry.");
  }
  const expiry = BigInt(expires) > maxSshExpiry ? null : Number(expires);
  return { id, title, fingerprint, created: seconds(created), lastUsed: seconds(lastUsed), expires: expiry };
}

export async function readSshKeys(token: string, requestId?: string): Promise<PersonalSshKey[]> {
  const { keys } = await openGitClient().listKeyUsage(token, requestId);
  if (!Array.isArray(keys)) throw new Error("Invalid SSH key list.");
  return keys.map(projectSshKey).reverse();
}
