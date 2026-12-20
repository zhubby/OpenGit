/**
 * [INPUT]: 当前 MR、已审阅源提交和评审决定。
 * [OUTPUT]: 绑定确切 head 的真实评审结果。
 * [POS]: Review 固定写入口，不自动重试过期审批。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { upstreamFailure } from "@/lib/api/opengit";
import { bodyObject, mergeRequest, oid, type MergeContext } from "@/lib/reviews-live/api";
import { decision } from "@/lib/reviews-live/projection";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function POST(request: Request, context: MergeContext) {
  try {
    const value = await mergeRequest(request, context, true); if (value instanceof Response) return value;
    if (request.headers.has("idempotency-key")) return jsonFailure(request, 400, "BAD_REQUEST", "Idempotency keys are unsupported for this operation.");
    const body = await bodyObject(request, ["head", "verdict", "body"]); if (body instanceof Response) return body;
    if (!oid(body.head) || !["approve", "changes", "comment"].includes(String(body.verdict)) || typeof body.body !== "string") return jsonFailure(request, 400, "BAD_REQUEST", "Invalid review.");
    return jsonSuccess(request, { review: decision(await value.client.review(value.session.token, { ...value.key, head: body.head, verdict: body.verdict, body: body.body }, value.requestId)) }, 201);
  } catch (error) { return upstreamFailure(request, error); }
}
