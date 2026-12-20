/**
 * [INPUT]: 当前会话、仓库路径和唯一账号或团队及角色。
 * [OUTPUT]: 仓库管理员新增、更新或撤销授权后的确认。
 * [POS]: SetCollaborator 固定入口，角色零代表移除。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, noContent } from "@/lib/api/errors";
import { repoName, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { grantInput } from "@/lib/access/validation";
import { readMutation, requestId } from "@/lib/access/routes";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function PATCH(request: Request, context: { params: Promise<{ owner: string; name: string }> }) {
  const parsed = await readMutation(request, grantInput); if (parsed instanceof Response) return parsed;
  const { owner, name } = await context.params; const repo = repoName(owner, name); if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path.");
  try { await requestClient(request).setCollaborator(parsed.session.token, { repo, ...parsed.input }, requestId(request)); return noContent(request); }
  catch (error) { return upstreamFailure(request, error); }
}
