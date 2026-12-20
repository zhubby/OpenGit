/**
 * [INPUT]: 当前会话、组织路径、团队成员或父子关系。
 * [OUTPUT]: 组织所有者执行的团队成员和继承关系变更。
 * [POS]: SetTeamMember/SetTeamParent 固定入口，循环检查由后端执行。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, noContent } from "@/lib/api/errors";
import { requestClient, upstreamFailure } from "@/lib/api/opengit";
import { memberInput, named, object } from "@/lib/access/validation";
import { orgPath, readMutation, requestId } from "@/lib/access/routes";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function PATCH(request: Request, context: { params: Promise<{ org: string }> }) {
  const parsed = await readMutation(request, value => memberInput(value, true)); if (parsed instanceof Response) return parsed;
  const org = await orgPath(context.params); if (!org) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid organization path.");
  try { await requestClient(request).setTeamMember(parsed.session.token, { org, ...parsed.input }, requestId(request)); return noContent(request); }
  catch (error) { return upstreamFailure(request, error); }
}
export async function PUT(request: Request, context: { params: Promise<{ org: string }> }) {
  const parsed = await readMutation(request, value => {
    const input = object(value, ["parent", "child", "remove"]);
    return input && named(input.parent) && named(input.child) && typeof input.remove === "boolean" ? { parent: input.parent, child: input.child, remove: input.remove } : null;
  });
  if (parsed instanceof Response) return parsed;
  const org = await orgPath(context.params); if (!org) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid organization path.");
  try { await requestClient(request).setTeamParent(parsed.session.token, { org, ...parsed.input }, requestId(request)); return noContent(request); }
  catch (error) { return upstreamFailure(request, error); }
}
