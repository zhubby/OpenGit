/**
 * [INPUT]: 已认证会话和仓库路径。
 * [OUTPUT]: 真实发布列表投影，草稿可见性由上游角色权限控制。
 * [POS]: 固定 ListReleases BFF，不接受虚构分页或任意 RPC。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, repoName, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { projectRelease } from "@/lib/releases-live/contracts";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string }> }) {
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name } = await context.params; const repo = repoName(owner, name);
  if (!repo || new URL(request.url).searchParams.size) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid release query.");
  try { const result = await requestClient(request).listReleases(session.token, { repo }, request.headers.get("x-request-id") ?? undefined); return jsonSuccess(request, { releases: Array.isArray(result.releases) ? result.releases.map(item => projectRelease(item, repo)) : [] }); } catch (error) { return upstreamFailure(request, error); }
}
