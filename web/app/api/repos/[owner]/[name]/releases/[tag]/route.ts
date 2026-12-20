/**
 * [INPUT]: 已认证会话、仓库路径和 base64url 标签键。
 * [OUTPUT]: 真实发布详情与附件投影，内部 blob ID 保持私有。
 * [POS]: 固定 GetRelease/ListAssets 聚合 BFF。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, repoName, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { decodeReleaseKey, projectRelease, projectAsset } from "@/lib/releases-live/contracts";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string; tag: string }> }) {
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name, tag: key } = await context.params; const repo = repoName(owner, name); const tag = decodeReleaseKey(key);
  if (!repo || !tag || new URL(request.url).searchParams.size) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid release path.");
  try { const client = requestClient(request); const id = request.headers.get("x-request-id") ?? undefined; const release = projectRelease(await client.getRelease(session.token, { repo, tag }, id), repo); const result = await client.listAssets(session.token, { repo, tag }, id); release.assets = Array.isArray(result.assets) ? result.assets.map(projectAsset) : []; return jsonSuccess(request, { release }); } catch (error) { return upstreamFailure(request, error); }
}
