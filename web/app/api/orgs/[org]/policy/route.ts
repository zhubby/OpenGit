/**
 * [INPUT]: 当前会话、组织路径与零到五的默认仓库角色。
 * [OUTPUT]: 组织所有者变更默认权限后的确认。
 * [POS]: SetOrgDefault 固定入口，不接受跨组织字段。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, noContent } from "@/lib/api/errors";
import { requestClient, upstreamFailure } from "@/lib/api/opengit";
import { object, role } from "@/lib/access/validation";
import { orgPath, readMutation, requestId } from "@/lib/access/routes";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function PATCH(request: Request, context: { params: Promise<{ org: string }> }) {
  const parsed = await readMutation(request, value => { const input = object(value, ["role"]); return input && role(input.role) ? { role: input.role } : null; });
  if (parsed instanceof Response) return parsed;
  const org = await orgPath(context.params); if (!org) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid organization path.");
  try { await requestClient(request).setOrgDefault(parsed.session.token, { org, ...parsed.input }, requestId(request)); return noContent(request); }
  catch (error) { return upstreamFailure(request, error); }
}
