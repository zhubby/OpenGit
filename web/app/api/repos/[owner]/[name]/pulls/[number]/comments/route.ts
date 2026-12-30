/**
 * [INPUT]: MR 评论、可选行号定位或既有讨论的解决状态。
 * [OUTPUT]: 带幂等键的评论、回复或更新后的讨论。
 * [POS]: Comment 固定入口，沿用后端作者及仓库协作授权。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { positiveInt, strictNonNegativeInt, upstreamFailure } from "@/lib/api/opengit";
import { bodyObject, mergeRequest, oid, queryFields, type MergeContext } from "@/lib/reviews-live/api";
import { discussion } from "@/lib/reviews-live/projection";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request, context: MergeContext) {
  try {
    const value = await mergeRequest(request, context); if (value instanceof Response) return value;
    const query = queryFields(request, ["after", "limit"]); const after = strictNonNegativeInt(query?.get("after") ?? "0"); const limit = strictNonNegativeInt(query?.get("limit") ?? "50");
    if (!query || after === null || limit === null || after !== BigInt(after).toString() || limit !== BigInt(limit).toString() || BigInt(limit) < BigInt(1) || BigInt(limit) > BigInt(200)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid discussion pagination.");
    const page = await value.client.listCommentPage(value.session.token, { ...value.key, after, limit }, value.requestId);
    return jsonSuccess(request, { comments: Array.isArray(page.comments) ? page.comments.map(discussion) : [], next: String(page.next ?? after), more: page.more === true });
  } catch (error) { return upstreamFailure(request, error); }
}
export async function POST(request: Request, context: MergeContext) {
  try {
    const value = await mergeRequest(request, context, true); if (value instanceof Response) return value;
    const idempotencyKey = request.headers.get("idempotency-key"); if (!idempotencyKey || !/^[\x20-\x7e]{1,128}$/.test(idempotencyKey)) return jsonFailure(request, 400, "BAD_REQUEST", "A valid idempotency key is required.");
    const body = await bodyObject(request, ["body", "path", "line", "oid", "replyTo", "id", "resolve"]); if (body instanceof Response) return body;
    if (typeof body.body !== "string" || (body.path !== undefined && (typeof body.path !== "string" || body.path.length > 4096)) || (body.line !== undefined && (typeof body.line !== "string" || !positiveInt(body.line))) || (body.oid !== undefined && !oid(body.oid)) || (body.replyTo !== undefined && (typeof body.replyTo !== "string" || !positiveInt(body.replyTo))) || (body.id !== undefined && (typeof body.id !== "string" || !positiveInt(body.id))) || (body.resolve !== undefined && (typeof body.resolve !== "boolean" || !body.id)) || (body.path && (!body.line || !body.oid))) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid discussion.");
    return jsonSuccess(request, { comment: discussion(await value.client.comment(value.session.token, { ...value.key, ...body }, value.requestId, idempotencyKey)) }, body.id ? 200 : 201);
  } catch (error) { return upstreamFailure(request, error); }
}

export async function DELETE(request: Request, context: MergeContext) {
  try {
    const value = await mergeRequest(request, context, true); if (value instanceof Response) return value;
    if (request.headers.has("idempotency-key")) return jsonFailure(request, 400, "BAD_REQUEST", "Idempotency keys are unsupported for this operation.");
    const body = await bodyObject(request, ["id"]); if (body instanceof Response) return body;
    if (typeof body.id !== "string" || !positiveInt(body.id)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid comment.");
    await value.client.deleteComment(value.session.token, { ...value.key, id: body.id }, value.requestId);
    return jsonSuccess(request, {});
  } catch (error) { return upstreamFailure(request, error); }
}
