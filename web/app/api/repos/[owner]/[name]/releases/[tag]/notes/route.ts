/**
 * [INPUT]: 已认证会话、发布标签。
 * [OUTPUT]: 服务端生成的发布说明和提交摘要。
 * [POS]: GenerateReleaseNotes 的只读 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { decodeReleaseKey } from "@/lib/releases-live/contracts";
import { isSession, repoName, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string; tag: string }> }) {
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name, tag: key } = await context.params; const repo = repoName(owner, name); const tag = decodeReleaseKey(key);
  if (!repo || !tag || new URL(request.url).searchParams.size) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid release notes path.");
  try { const result = await requestClient(request).generateReleaseNotes(session.token, { repo, tag }, request.headers.get("x-request-id") ?? undefined); return jsonSuccess(request, { repo, tag, previous: String(result.previous ?? ""), target: String(result.target ?? ""), body: String(result.body ?? ""), commits: Array.isArray(result.commits) ? result.commits.map(value => ({ oid: String(value.oid ?? ""), message: String(value.message ?? ""), author: String(value.author ?? ""), created: String(value.created ?? "") })) : [], truncated: result.truncated === true }); }
  catch (error) { return upstreamFailure(request, error); }
}
