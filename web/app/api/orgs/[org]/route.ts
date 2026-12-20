/**
 * [INPUT]: 当前完整个人会话与组织路径。
 * [OUTPUT]: 当前组织成员、团队继承与默认角色。
 * [POS]: 组织页面聚合读取，非成员由上游拒绝。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { organization } from "@/lib/access/data";
import { noQuery, orgPath } from "@/lib/access/routes";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ org: string }> }) {
  const query = noQuery(request); if (query) return query;
  const session = await requireSession(request); if (!isSession(session)) return session;
  const org = await orgPath(context.params); if (!org) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid organization path.");
  try { return jsonSuccess(request, await organization(session.token, org)); } catch (error) { return upstreamFailure(request, error); }
}
