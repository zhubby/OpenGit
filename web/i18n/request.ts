/**
 * [INPUT]: 请求头、真实会话和本人语言偏好。
 * [OUTPUT]: 同一请求的语言、词典、UTC 与首屏时间。
 * [POS]: 无语言路径的 next-intl 服务端配置，不跨账号缓存。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { headers, cookies } from "next/headers";
import { getRequestConfig } from "next-intl/server";
import { currentSession } from "@/lib/auth/session";
import { readUserPreferences } from "@/lib/account/preferences";
import { resolveLocale } from "./resolve";
import { isLanguagePreference, type LanguagePreference } from "./config";
import { loadMessages } from "./messages";
export default getRequestConfig(async () => {
  let preference: LanguagePreference = "auto";
  if (process.env.OPENGIT_WEB_DATA_SOURCE === "remote") {
    try {
      const session = await currentSession();
      if (session) preference = await readUserPreferences(session.token);
    } catch { /* 语言故障按浏览器降级，页面仍独立检查身份与资源权限。 */ }
  } else {
    const demo = (await cookies()).get("opengit_demo_language")?.value;
    if (isLanguagePreference(demo)) preference = demo;
  }
  const locale = resolveLocale(preference, (await headers()).get("accept-language"));
  return { locale, messages: await loadMessages(locale), timeZone: "UTC", now: new Date() };
});
