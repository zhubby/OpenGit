/**
 * [INPUT]: 已认证 Issue 评论分页游标、评论正文、回复目标或讨论变更。
 * [OUTPUT]: 脱敏评论分页、评论创建/编辑/解决结果或删除回执。
 * [POS]: 固定 Comment/ResolveDiscussion/DeleteComment BFF，每次写入重新验证 Issue 权限。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { projectIssueComment, projectIssueCommentPage } from "@/lib/issues/comments";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { csrfFailure, readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
import { isSession, positiveInt, repoName, strictNonNegativeInt, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { owner: string; name: string; number: string };
function validPath(owner: string, name: string, number: string): string | null {
  const parsed = positiveInt(number);
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(owner) && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(name) ? parsed : null;
}
async function readIssue(request: Request, session: { token: string }, repo: string, number: string) {
  const client = requestClient(request);
  const item = await client.getItem(session.token, { repo, number }, request.headers.get("x-request-id") ?? undefined);
  if (item.kind !== "issue") return { response: jsonFailure(request, 404, "NOT_FOUND", "Issue not found.") } as const;
  return { client, id: request.headers.get("x-request-id") ?? undefined } as const;
}
async function jsonBody(request: Request): Promise<Record<string, unknown> | Response> {
  let raw: unknown;
  try { raw = await readJsonBody(request); } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return jsonFailure(request, 413, "BAD_REQUEST", error.message);
    return jsonFailure(request, 400, "BAD_REQUEST", "The request body must be JSON.");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid discussion body.");
  return raw as Record<string, unknown>;
}

export async function POST(request: Request, context: { params: Promise<Params> }) {
  const csrf = await csrfFailure(request); if (csrf) return csrf;
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name, number } = await context.params; const itemNumber = validPath(owner, name, number); const repo = `${owner}/${name}`;
  if (!itemNumber) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid issue path.");
  const body = await jsonBody(request); if (body instanceof Response) return body;
  const allowed = new Set(["body", "replyTo", "id", "resolve", "attachmentIds"]);
  if (Object.keys(body).some(field => !allowed.has(field))) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid discussion body.");
  const id = body.id === undefined ? "" : body.id;
  const replyTo = body.replyTo === undefined ? "" : body.replyTo;
  if ((id && (typeof id !== "string" || !positiveInt(id))) || (replyTo && (typeof replyTo !== "string" || !positiveInt(replyTo)))) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid discussion identifier.");
  if (body.resolve !== undefined && (typeof body.resolve !== "boolean" || !id)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid discussion resolution.");
  if (body.attachmentIds !== undefined && (!Array.isArray(body.attachmentIds) || body.attachmentIds.length > 16 || body.attachmentIds.some(item => typeof item !== "string" || !/^[a-f0-9]{32,128}$/.test(item)))) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid attachment identifiers.");
  if (replyTo && id) return jsonFailure(request, 400, "BAD_REQUEST", "A reply cannot edit a discussion.");
  if (body.body !== undefined && (typeof body.body !== "string" || body.body.length > 65536 || !body.body.trim())) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid comment body.");
  if (!id && typeof body.body !== "string") return jsonFailure(request, 400, "BAD_REQUEST", "Comment body is required.");
  const idempotencyKey = request.headers.get("idempotency-key");
  if (!id && (!idempotencyKey || !/^[\x20-\x7e]{1,128}$/.test(idempotencyKey))) return jsonFailure(request, 400, "BAD_REQUEST", "A valid idempotency key is required.");
  try {
    const checked = await readIssue(request, session, repo, itemNumber); if ("response" in checked) return checked.response;
    const input: Record<string, unknown> = { repo, number: itemNumber, id: id || "0" };
    if (body.body !== undefined) input.body = body.body;
    if (replyTo) input.replyTo = replyTo;
    if (body.attachmentIds !== undefined) input.attachmentIds = body.attachmentIds;
    let comment;
    if (body.resolve !== undefined) comment = await checked.client.resolveDiscussion(session.token, { ...input, resolve: body.resolve }, checked.id);
    else comment = await checked.client.comment(session.token, { ...input, replyTo: replyTo || "0" }, checked.id, idempotencyKey ?? undefined);
    return jsonSuccess(request, { comment: projectIssueComment(comment) }, id ? 200 : 201);
  } catch (error) { return upstreamFailure(request, error); }
}

export async function DELETE(request: Request, context: { params: Promise<Params> }) {
  const csrf = await csrfFailure(request); if (csrf) return csrf;
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name, number } = await context.params; const itemNumber = validPath(owner, name, number); const repo = `${owner}/${name}`;
  const id = new URL(request.url).searchParams.get("id");
  if (!itemNumber || !id || !positiveInt(id)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid comment identifier.");
  try {
    const checked = await readIssue(request, session, repo, itemNumber); if ("response" in checked) return checked.response;
    await checked.client.deleteComment(session.token, { repo, number: itemNumber, id }, checked.id);
    return jsonSuccess(request, { deleted: true });
  } catch (error) { return upstreamFailure(request, error); }
}

export async function GET(request: Request, context: { params: Promise<Params> }) {
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name, number } = await context.params; const repo = repoName(owner, name); const itemNumber = positiveInt(number);
  const query = new URL(request.url).searchParams;
  if (!repo || !itemNumber || [...query.keys()].some(key => !["after", "limit"].includes(key) || query.getAll(key).length !== 1)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid comment query.");
  const after = strictNonNegativeInt(query.get("after") ?? "0"); const limit = strictNonNegativeInt(query.get("limit") ?? "50");
  if (after === null || limit === null || BigInt(limit) < BigInt(1) || BigInt(limit) > BigInt(200)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid comment pagination.");
  try { const checked = await readIssue(request, session, repo, itemNumber); if ("response" in checked) return checked.response; return jsonSuccess(request, projectIssueCommentPage(await checked.client.listCommentPage(session.token, { repo, number: itemNumber, after, limit }, checked.id))); }
  catch (error) { return upstreamFailure(request, error); }
}
