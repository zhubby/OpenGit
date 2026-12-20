/**
 * [INPUT]: 本人会话、同源 CSRF 请求和严格的语言 JSON。
 * [OUTPUT]: 真实账号偏好与当前请求解析语言，无其他账号写入入口。
 * [POS]: 个人设置 BFF，仅调用固定的本人偏好 RPC。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { requireSession, isSession, upstreamFailure } from "@/lib/api/opengit";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { csrfFailure, readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
import { readUserPreferences, saveUserPreferences } from "@/lib/account/preferences";
import { isLanguagePreference } from "@/i18n/config";
import { resolveLocale } from "@/i18n/resolve";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  try {
    const language = await readUserPreferences(session.token);
    return jsonSuccess(request, { language, resolvedLanguage: resolveLocale(language, request.headers.get("accept-language")) });
  } catch (error) { return upstreamFailure(request, error); }
}
export async function PATCH(request: Request) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const security = await csrfFailure(request);
  if (security) return security;
  let body: unknown;
  try { body = await readJsonBody(request, 512); }
  catch (error) { return jsonFailure(request, error instanceof RequestBodyTooLargeError ? 413 : 400, "BAD_REQUEST", "A valid bounded JSON body is required."); }
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 1 || !("language" in body) || !isLanguagePreference(body.language)) {
    return jsonFailure(request, 400, "BAD_REQUEST", "A supported language preference is required.");
  }
  try {
    const language = await saveUserPreferences(session.token, body.language);
    return jsonSuccess(request, { language, resolvedLanguage: resolveLocale(language, request.headers.get("accept-language")) });
  } catch (error) { return upstreamFailure(request, error); }
}
