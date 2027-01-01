/**
 * [INPUT]: 讨论主题回复游标查询或写入。
 * [OUTPUT]: 回复列表或新回复。
 * [POS]: Forum replies 固定 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, repoName, requireSession, requestClient, strictNonNegativeInt, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody } from "@/lib/api/security";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string; topic: string }> }) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const { owner, name, topic } = await context.params;
  const repo = repoName(owner, name);
  const query = new URL(request.url).searchParams;
  const after = strictNonNegativeInt(query.get("after") ?? "0");
  const limit = strictNonNegativeInt(query.get("limit") ?? "50");
  if (!repo || !after || !limit) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid reply query.");
  try {
    const result = await requestClient(request).listForumReplies(session.token, { repo, topic, after, limit });
    return jsonSuccess(request, { replies: Array.isArray(result.replies) ? result.replies : [] });
  } catch (error) { return upstreamFailure(request, error); }
}

export async function POST(request: Request, context: { params: Promise<{ owner: string; name: string; topic: string }> }) { const csrf = await csrfFailure(request); if (csrf) return csrf; const session = await requireSession(request); if (!isSession(session)) return session; const { owner, name, topic } = await context.params; const repo = repoName(owner, name); if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path."); let value: unknown; try { value = await readJsonBody(request, 100_000); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Invalid reply body."); } const body = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; if (typeof body.body !== "string") return jsonFailure(request, 400, "BAD_REQUEST", "Reply body is required."); try { return jsonSuccess(request, { reply: await requestClient(request).createForumReply(session.token, { repo, topic, body: body.body, replyTo: typeof body.replyTo === "string" ? body.replyTo : "0" }, request.headers.get("x-request-id") ?? undefined) }, 201); } catch (error) { return upstreamFailure(request, error); } }
