/**
 * [INPUT]: 已认证 Issue 评论分页游标、写入正文与幂等键。
 * [OUTPUT]: 脱敏评论分页或新建评论，游标保持 int64 字符串。
 * [POS]: 固定 ListCommentPage/Comment BFF，每页重新验证仓库授权。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { projectIssueCommentPage } from "@/lib/issues/comments";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { csrfFailure, readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
import { isSession, positiveInt, repoName, strictNonNegativeInt, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request, context: { params: Promise<{ owner: string; name: string; number: string }> }) {
  const csrf = await csrfFailure(request); if (csrf) return csrf;
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name, number } = await context.params; const repo = `${owner}/${name}`; const itemNumber = positiveInt(number); if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(owner) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(name) || !itemNumber) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid issue path.");
  const idempotencyKey = request.headers.get("idempotency-key"); if (!idempotencyKey || !/^[\x20-\x7e]{1,128}$/.test(idempotencyKey)) return jsonFailure(request, 400, "BAD_REQUEST", "A valid idempotency key is required.");
  let body: unknown; try { body = await readJsonBody(request); } catch (error) { if (error instanceof RequestBodyTooLargeError) return jsonFailure(request, 413, "BAD_REQUEST", error.message); return jsonFailure(request, 400, "BAD_REQUEST", "The request body must be JSON."); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid comment body.");
  const value = body as Record<string, unknown>; if (Object.keys(value).some((field) => field !== "body" && field !== "replyTo") || typeof value.body !== "string" || !value.body.trim() || (value.replyTo !== undefined && (typeof value.replyTo !== "string" || (value.replyTo && !positiveInt(value.replyTo))))) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid comment body.");
  try { const client = requestClient(request); const item = await client.getItem(session.token, { repo, number: itemNumber }, request.headers.get("x-request-id") ?? undefined); if (item.kind !== "issue") return jsonFailure(request, 404, "NOT_FOUND", "Issue not found."); const comment = await client.comment(session.token, { repo, number: itemNumber, id: "0", body: value.body, replyTo: value.replyTo ?? "0" }, request.headers.get("x-request-id") ?? undefined, idempotencyKey); return jsonSuccess(request, { comment: { id: String(comment.id ?? "0"), author: String(comment.author ?? ""), body: String(comment.body ?? ""), replyTo: String(comment.replyTo ?? comment.reply_to ?? "0"), created: String(comment.created ?? "0") } }, 201); } catch (error) { return upstreamFailure(request, error); }
}

export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string; number: string }> }) {
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name, number } = await context.params; const repo = repoName(owner, name); const itemNumber = positiveInt(number);
  const query = new URL(request.url).searchParams;
  if (!repo || !itemNumber || [...query.keys()].some(key => !["after", "limit"].includes(key) || query.getAll(key).length !== 1)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid comment query.");
  const after = strictNonNegativeInt(query.get("after") ?? "0"); const limit = strictNonNegativeInt(query.get("limit") ?? "50");
  if (after === null || limit === null || BigInt(limit) < BigInt(1) || BigInt(limit) > BigInt(200)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid comment pagination.");
  try { const client = requestClient(request); const id = request.headers.get("x-request-id") ?? undefined; const key = { repo, number: itemNumber }; const item = await client.getItem(session.token, key, id); if (item.kind !== "issue") return jsonFailure(request, 404, "NOT_FOUND", "Issue not found."); return jsonSuccess(request, projectIssueCommentPage(await client.listCommentPage(session.token, { ...key, after, limit }, id))); }
  catch (error) { return upstreamFailure(request, error); }
}
