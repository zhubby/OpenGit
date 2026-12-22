/**
 * [INPUT]: 个人 SSH 密钥表单或请求体中的标题和 OpenSSH 公钥。
 * [OUTPUT]: UTF-8 字节限制、单行格式、Ed25519 数据结构和 Web 可编辑的日期上限。
 * [POS]: 浏览器与 BFF 共用的输入边界，服务端仍由 OpenGit 解析公钥。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
const bytes = (value: string) => new TextEncoder().encode(value).length;
const privateKey = /-----BEGIN [^\r\n]*PRIVATE KEY-----/i;
export const maxSshExpiry = Date.parse("9999-12-31T23:59:59Z") / 1000;

export function validSshKeyTitle(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && bytes(value.trim()) <= 128 &&
    !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value) && !privateKey.test(value);
}

export function validSshPublicKey(value: unknown): value is string {
  if (typeof value !== "string" || bytes(value) > 4096 || privateKey.test(value)) return false;
  const match = /^ssh-ed25519 ([A-Za-z0-9+/]{68})(?: [^\x00-\x1f\x7f-\x9f\u2028\u2029]*)?$/.exec(value.trim());
  // 两段 SSH string 分别为 11 字节的算法名与 32 字节的公钥，共 51 字节。
  return !!match && atob(match[1]).startsWith("\x00\x00\x00\x0bssh-ed25519\x00\x00\x00\x20");
}
