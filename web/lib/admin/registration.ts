/**
 * [INPUT]: 管理员提交的注册策略或 Core 的 RegistrationPolicy 响应。
 * [OUTPUT]: 四种注册模式、邮箱验证开关和无损的正 int64 版本号。
 * [POS]: Admin 注册策略表单与 BFF 共用的校验和响应投影，拒绝跳过版本检查的 0。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export const registrationModes = ["open", "verified_email", "invite_only", "closed"] as const;
export type RegistrationPolicy = {
  mode: typeof registrationModes[number];
  requireEmailVerify: boolean;
  version: string;
};

export function parseRegistrationPolicy(input: Record<string, unknown>): RegistrationPolicy | null {
  const { mode, requireEmailVerify, version } = input;
  const allowedMode = registrationModes.find(value => value === mode);
  if (!allowedMode || typeof requireEmailVerify !== "boolean" || typeof version !== "string"
    || !/^[1-9]\d{0,18}$/.test(version) || BigInt(version) > BigInt("9223372036854775807")) return null;
  return { mode: allowedMode, requireEmailVerify, version };
}

export function projectRegistrationPolicy(input: Record<string, unknown>): RegistrationPolicy {
  const result = parseRegistrationPolicy(input);
  if (!result) throw new Error("Invalid registration policy response.");
  return result;
}
