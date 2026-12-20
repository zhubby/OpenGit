/**
 * [INPUT]: 当前会话、仓库路径与完整引用保护规则。
 * [OUTPUT]: 仓库管理员替换或移除指定规则后的安全投影。
 * [POS]: SetRefRule 固定入口，后端强制检查策略及服务令牌引用。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { repoName, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { projectRule } from "@/lib/access/contracts";
import { ruleInput, object, list } from "@/lib/access/validation";
import { readMutation, requestId } from "@/lib/access/routes";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function PUT(request: Request, context: { params: Promise<{ owner: string; name: string }> }) {
  const parsed = await readMutation(request, ruleInput); if (parsed instanceof Response) return parsed;
  const { owner, name } = await context.params; const repo = repoName(owner, name); if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path.");
  try { const result = await requestClient(request).setRefRule(parsed.session.token, { repo, ...parsed.input }, requestId(request)); return jsonSuccess(request, { rule: projectRule(result) }); }
  catch (error) { return upstreamFailure(request, error); }
}

export async function PATCH(request: Request, context: { params: Promise<{ owner: string; name: string }> }) {
  const parsed = await readMutation(request, value => {
    const input = object(value, ["requireMr", "approvals", "checks", "resolveThreads", "protectTags"]);
    return input && typeof input.requireMr === "boolean" && typeof input.resolveThreads === "boolean" && typeof input.protectTags === "boolean" && typeof input.approvals === "string" && /^(?:0|[1-9]\d{0,2})$/.test(input.approvals) && Number(input.approvals) <= 100 && list(input.checks) ? input : null;
  });
  if (parsed instanceof Response) return parsed;
  const { owner, name } = await context.params; const repo = repoName(owner, name); if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path.");
  try { await requestClient(request).setRules(parsed.session.token, { repo, ...parsed.input }, requestId(request)); return jsonSuccess(request, { saved: true }); }
  catch (error) { return upstreamFailure(request, error); }
}
