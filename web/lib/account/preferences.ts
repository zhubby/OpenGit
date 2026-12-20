/**
 * [INPUT]: 当前账号凭证和本人语言偏好 RPC。
 * [OUTPUT]: 严格投影后的语言设置，不接收其他账号标识。
 * [POS]: 账号设置与请求级语言解析的服务端边界。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cache } from "react";
import { isLanguagePreference, type LanguagePreference } from "@/i18n/config";
import { openGitClient } from "@/lib/opengit/grpc";
export function projectLanguage(value: unknown): LanguagePreference {
  if (!isLanguagePreference(value)) throw new Error("Invalid user language preference.");
  return value;
}
export const readUserPreferences = cache(async (token: string): Promise<LanguagePreference> => {
  const value = await openGitClient().getUserPreferences(token);
  return projectLanguage(value.language);
});
export async function saveUserPreferences(token: string, language: LanguagePreference): Promise<LanguagePreference> {
  const value = await openGitClient().updateUserPreferences(token, { language });
  return projectLanguage(value.language);
}
