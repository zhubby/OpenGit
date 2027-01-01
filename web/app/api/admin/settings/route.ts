/**
 * [INPUT]: 实时管理员身份、同源 CSRF 证明、当前版本号和完整运行参数。
 * [OUTPUT]: 当前配置或更新后带新版本的配置，冲突时返回 409。
 * [POS]: Admin 系统配置 BFF，读写均独立执行管理员门禁。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { requireAdministrator } from "@/lib/admin/api";
import { parseSystemSettings, projectSystemSettings, settingKeys } from "@/lib/admin/settings";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure } from "@/lib/api/security";
import { objectBody } from "@/lib/api/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await requireAdministrator(request);
  if (!isSession(session)) return session;
  if (new URL(request.url).search) return jsonFailure(request, 400, "BAD_REQUEST", "Unexpected query parameters.");
  try {
    const result = await requestClient(request).getSystemSettings(session.token, request.headers.get("x-request-id") ?? undefined);
    return jsonSuccess(request, projectSystemSettings(result));
  } catch (error) { return upstreamFailure(request, error); }
}

export async function PATCH(request: Request) {
  const session = await requireAdministrator(request);
  if (!isSession(session)) return session;
  const failure = await csrfFailure(request);
  if (failure) return failure;
  if (new URL(request.url).search) return jsonFailure(request, 400, "BAD_REQUEST", "Unexpected query parameters.");
  const body = await objectBody(request, ["revision", ...settingKeys]);
  if (body instanceof Response) return body;
  const settings = parseSystemSettings(body);
  if (!settings) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid system settings.");
  try {
    const result = await requestClient(request).updateSystemSettings(session.token, { ...settings, minFreeBytes: String(settings.minFreeBytes) }, request.headers.get("x-request-id") ?? undefined);
    return jsonSuccess(request, projectSystemSettings(result));
  } catch (error) { return upstreamFailure(request, error); }
}
