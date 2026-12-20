/**
 * [INPUT]: 当前会话、组织路径及成员账号和角色。
 * [OUTPUT]: 由组织所有者执行的真实成员新增、更新或移除。
 * [POS]: SetMember 固定写入入口，最后所有者约束由事务核验。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, noContent } from "@/lib/api/errors";
import { requestClient, upstreamFailure } from "@/lib/api/opengit";
import { memberInput } from "@/lib/access/validation";
import { orgPath, readMutation, requestId } from "@/lib/access/routes";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function PATCH(request: Request, context: { params: Promise<{ org: string }> }) {
  const parsed = await readMutation(request, value => memberInput(value)); if (parsed instanceof Response) return parsed;
  const org = await orgPath(context.params); if (!org) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid organization path.");
  try { await requestClient(request).setMember(parsed.session.token, { org, ...parsed.input }, requestId(request)); return noContent(request); }
  catch (error) { return upstreamFailure(request, error); }
}
