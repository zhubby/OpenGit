/**
 * [INPUT]: Admin 会话和规范化组织名。
 * [OUTPUT]: 单个组织的脱敏摘要与聚合统计。
 * [POS]: 每次请求复核实例管理员权限。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, pathPart, upstreamFailure } from "@/lib/api/opengit";
import { requireAdministrator } from "@/lib/admin/api";
import { loadAdminOrganization } from "@/lib/admin/data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ org: string }> }) {
  const session = await requireAdministrator(request);
  if (!isSession(session)) return session;
  const { org } = await params;
  const name = pathPart(org);
  if (!name) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid organization name.");
  try { return jsonSuccess(request, await loadAdminOrganization(session.token, name, request.headers.get("x-request-id") ?? undefined)); }
  catch (error) { return upstreamFailure(request, error); }
}
