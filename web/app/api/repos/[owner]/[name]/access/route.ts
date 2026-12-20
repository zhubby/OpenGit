/**
 * [INPUT]: 当前会话、仓库路径与可选单个完整引用名称。
 * [OUTPUT]: 当前有效角色来源、直接授权、引用规则或生效引用策略。
 * [POS]: 仓库访问面板固定读取入口，私有资源继续由上游授权。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, repoName, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { repositoryAccess } from "@/lib/access/data";
import { entries, projectRule } from "@/lib/access/contracts";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string }> }) {
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name } = await context.params; const repo = repoName(owner, name); if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path.");
  const query = new URL(request.url).searchParams;
  if ([...query.keys()].some(key => key !== "ref") || query.getAll("ref").length > 1) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid policy query.");
  const ref = query.get("ref");
  if (ref !== null && (ref.length > 256 || !/^refs\/(heads|tags)\/[^\x00-\x20\x7f*]+$/.test(ref))) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid reference.");
  try {
    if (ref === null) return jsonSuccess(request, await repositoryAccess(session.token, repo));
    const value = await requestClient(request).getRefPolicy(session.token, { repo, name: ref });
    return jsonSuccess(request, { policy: { name: String(value.name ?? ""), matching: entries(value, "matching").map(projectRule), defaultBranch: value.defaultBranch === true, requireMr: value.requireMr === true, denyForce: value.denyForce === true, denyDelete: value.denyDelete === true, signed: value.signed === true, codeowners: value.codeowners === true, resolveThreads: value.resolveThreads === true, upToDate: value.upToDate === true, approvals: String(value.approvals ?? "0"), checks: Array.isArray(value.checks) ? value.checks.map(String) : [], mergeChecks: Array.isArray(value.mergeChecks) ? value.mergeChecks.map(String) : [], pushAccess: value.pushAccess === true, mergeAccess: value.mergeAccess === true, publishedTag: value.publishedTag === true } });
  } catch (error) { return upstreamFailure(request, error); }
}
