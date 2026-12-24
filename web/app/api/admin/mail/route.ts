/**
 * [INPUT]: 实时实例管理员身份、同源 CSRF 证明和显式 SMTP 参数。
 * [OUTPUT]: 系统邮箱配置，密码只可写入，回读仅标识是否已配置。
 * [POS]: Admin 邮件设置 BFF，读取和修改均独立执行管理员门禁。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { requireAdministrator } from "@/lib/admin/api";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure } from "@/lib/api/security";
import { objectBody, stringField } from "@/lib/api/validation";
import { mailSecurity, projectMailSettings } from "@/lib/mail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await requireAdministrator(request);
  if (!isSession(session)) return session;
  if (new URL(request.url).search) return jsonFailure(request, 400, "BAD_REQUEST", "Unexpected query parameters.");
  try {
    const result = await requestClient(request).getMailSettings(session.token, request.headers.get("x-request-id") ?? undefined);
    return jsonSuccess(request, projectMailSettings(result));
  } catch (error) { return upstreamFailure(request, error); }
}

export async function PATCH(request: Request) {
  const session = await requireAdministrator(request);
  if (!isSession(session)) return session;
  const failure = await csrfFailure(request);
  if (failure) return failure;
  if (new URL(request.url).search) return jsonFailure(request, 400, "BAD_REQUEST", "Unexpected query parameters.");
  const body = await objectBody(request, ["enabled", "host", "port", "security", "sender", "username", "password"]);
  if (body instanceof Response) return body;
  const { enabled, host, port, security, sender, username, password = "" } = body;
  if (typeof enabled !== "boolean" || !stringField(host, 253) || !mailSecurity(security) ||
    typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535 ||
    !stringField(sender, 254) || !stringField(username, 256) || !stringField(password, 1024) ||
    [host, sender, username].some(value => /[\r\n]/.test(value)) ||
    (security === "local" && (username || password))) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid mail settings.");
  }
  try {
    const result = await requestClient(request).updateMailSettings(session.token, {
      enabled, host: host.trim(), port, security, sender: sender.trim(), username: username.trim(), password,
    }, request.headers.get("x-request-id") ?? undefined);
    return jsonSuccess(request, projectMailSettings(result));
  } catch (error) { return upstreamFailure(request, error); }
}
