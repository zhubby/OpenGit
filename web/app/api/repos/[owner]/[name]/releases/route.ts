/**
 * [INPUT]: 已认证会话和仓库路径。
 * [OUTPUT]: 真实发布列表投影，草稿可见性由上游角色权限控制。
 * [POS]: 固定 ListReleases BFF，不接受虚构分页或任意 RPC。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { csrfFailure, readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
import { isSession, repoName, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { projectRelease } from "@/lib/releases-live/contracts";
import { releaseTag, releaseText } from "@/lib/releases-live/write";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string }> }) {
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name } = await context.params; const repo = repoName(owner, name);
  if (!repo || new URL(request.url).searchParams.size) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid release query.");
  try { const result = await requestClient(request).listReleases(session.token, { repo }, request.headers.get("x-request-id") ?? undefined); return jsonSuccess(request, { releases: Array.isArray(result.releases) ? result.releases.map(item => projectRelease(item, repo)) : [] }); } catch (error) { return upstreamFailure(request, error); }
}

export async function POST(request: Request, context: { params: Promise<{ owner: string; name: string }> }) {
  const csrf = await csrfFailure(request); if (csrf) return csrf;
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name } = await context.params; const repo = repoName(owner, name);
  if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path.");
  const key = request.headers.get("idempotency-key");
  if (!key || !/^[\x20-\x7e]{1,128}$/.test(key)) return jsonFailure(request, 400, "BAD_REQUEST", "A valid idempotency key is required.");
  let body: unknown;
  try { body = await readJsonBody(request, 73728); } catch (error) { return jsonFailure(request, error instanceof RequestBodyTooLargeError ? 413 : 400, "BAD_REQUEST", "Invalid JSON request."); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid release body.");
  const value = body as Record<string, unknown>; const allowed = new Set(["tag", "target", "name", "body", "draft", "prerelease"]);
  if (Object.keys(value).some(field => !allowed.has(field)) || !releaseTag(value.tag) || !releaseText(value.target ?? "", 240) || !releaseText(value.name ?? value.tag, 240) || !releaseText(value.body ?? "", 65536) || (value.draft !== undefined && typeof value.draft !== "boolean") || (value.prerelease !== undefined && typeof value.prerelease !== "boolean")) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid release body.");
  try {
    const release = await requestClient(request).createRelease(session.token, { repo, tag: value.tag, target: value.target ?? "", name: value.name ?? value.tag, body: value.body ?? "", draft: value.draft ?? true, prerelease: value.prerelease ?? false }, request.headers.get("x-request-id") ?? undefined, key);
    return jsonSuccess(request, { release: projectRelease(release, repo) }, 201);
  } catch (error) { return upstreamFailure(request, error); }
}
