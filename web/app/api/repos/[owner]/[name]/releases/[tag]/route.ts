/**
 * [INPUT]: 已认证会话、仓库路径和 base64url 标签键。
 * [OUTPUT]: 真实发布详情与附件投影，内部 blob ID 保持私有。
 * [POS]: 固定 GetRelease/ListAssets 聚合 BFF。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, repoName, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { decodeReleaseKey, projectRelease, projectAsset } from "@/lib/releases-live/contracts";
import { csrfFailure, readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
import { releaseText, releaseVersion } from "@/lib/releases-live/write";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string; tag: string }> }) {
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name, tag: key } = await context.params; const repo = repoName(owner, name); const tag = decodeReleaseKey(key);
  if (!repo || !tag || new URL(request.url).searchParams.size) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid release path.");
  try { const client = requestClient(request); const id = request.headers.get("x-request-id") ?? undefined; const release = projectRelease(await client.getRelease(session.token, { repo, tag }, id), repo); const result = await client.listAssets(session.token, { repo, tag }, id); release.assets = Array.isArray(result.assets) ? result.assets.map(projectAsset) : []; return jsonSuccess(request, { release }); } catch (error) { return upstreamFailure(request, error); }
}

export async function PATCH(request: Request, context: { params: Promise<{ owner: string; name: string; tag: string }> }) {
  const csrf = await csrfFailure(request); if (csrf) return csrf;
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name, tag: key } = await context.params; const repo = repoName(owner, name); const tag = decodeReleaseKey(key);
  if (!repo || !tag) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid release path.");
  let body: unknown;
  try { body = await readJsonBody(request, 73728); } catch (error) { return jsonFailure(request, error instanceof RequestBodyTooLargeError ? 413 : 400, "BAD_REQUEST", "Invalid JSON request."); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid release update.");
  const value = body as Record<string, unknown>; const allowed = new Set(["version", "target", "name", "body", "draft", "prerelease"]);
  if (Object.keys(value).some(field => !allowed.has(field)) || !releaseVersion(value.version) || (value.target !== undefined && !releaseText(value.target, 240)) || (value.name !== undefined && !releaseText(value.name, 240)) || (value.body !== undefined && !releaseText(value.body, 65536)) || (value.draft !== undefined && typeof value.draft !== "boolean") || (value.prerelease !== undefined && typeof value.prerelease !== "boolean")) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid release update.");
  try {
    const current = await requestClient(request).getRelease(session.token, { repo, tag }, request.headers.get("x-request-id") ?? undefined);
    const release = await requestClient(request).updateRelease(session.token, { ...current, repo, tag, version: value.version, ...(value.target !== undefined ? { target: value.target } : {}), ...(value.name !== undefined ? { name: value.name } : {}), ...(value.body !== undefined ? { body: value.body } : {}), ...(value.draft !== undefined ? { draft: value.draft } : {}), ...(value.prerelease !== undefined ? { prerelease: value.prerelease } : {}) }, request.headers.get("x-request-id") ?? undefined);
    return jsonSuccess(request, { release: projectRelease(release, repo) });
  } catch (error) { return upstreamFailure(request, error); }
}

export async function DELETE(request: Request, context: { params: Promise<{ owner: string; name: string; tag: string }> }) {
  const csrf = await csrfFailure(request); if (csrf) return csrf;
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name, tag: key } = await context.params; const repo = repoName(owner, name); const tag = decodeReleaseKey(key);
  if (!repo || !tag || new URL(request.url).searchParams.size) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid release path.");
  try { await requestClient(request).deleteRelease(session.token, { repo, tag }, request.headers.get("x-request-id") ?? undefined); return new Response(null, { status: 204 }); }
  catch (error) { return upstreamFailure(request, error); }
}
