/**
 * [INPUT]: 本人会话、仓库路径和代码统计查询。
 * [OUTPUT]: 默认分支的文件、语言、行数与提交变更趋势统计。
 * [POS]: 仓库代码统计只读 BFF，复用仓库权限和上游错误映射。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, projectRepositoryCodeStats, repoName, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string }> }) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const { owner, name } = await context.params;
  const repo = repoName(owner, name);
  if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path.");
  if (new URL(request.url).search) return jsonFailure(request, 400, "BAD_REQUEST", "Unsupported query options.");
  try {
    const result = await requestClient(request).getRepositoryCodeStats(session.token, { repo }, request.headers.get("x-request-id") ?? undefined);
    return jsonSuccess(request, { stats: projectRepositoryCodeStats(result) });
  } catch (error) {
    return upstreamFailure(request, error);
  }
}
