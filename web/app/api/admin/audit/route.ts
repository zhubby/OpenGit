/**
 * [INPUT]: 实例管理员会话、非负 int64 游标和 1 至 100 条的页大小。
 * [OUTPUT]: 真实领域审计事件及后续游标，不返回 detail、凭据或虚构的拒绝结果。
 * [POS]: Admin 审计只读 BFF，游标保持字符串并由服务端验证。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, strictNonNegativeInt, upstreamFailure } from "@/lib/api/opengit";
import { requireAdministrator } from "@/lib/admin/api";
import { loadAdminAudit } from "@/lib/admin/data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await requireAdministrator(request);
  if (!isSession(session)) return session;
  const query = new URL(request.url).searchParams;
  const after = strictNonNegativeInt(query.get("after") ?? "0");
  const rawLimit = query.get("limit") ?? "50";
  if ([...query.keys()].some(key => !["after", "limit"].includes(key) || query.getAll(key).length !== 1) || after === null || !/^[1-9]\d{0,2}$/.test(rawLimit) || Number(rawLimit) > 100) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid audit pagination.");
  }
  try { return jsonSuccess(request, await loadAdminAudit(session.token, after, Number(rawLimit), request.headers.get("x-request-id") ?? undefined)); }
  catch (error) { return upstreamFailure(request, error); }
}
