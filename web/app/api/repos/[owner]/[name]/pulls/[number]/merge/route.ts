/**
 * [INPUT]: 当前 MR、用户确认的确切 head/base 与合并方法。
 * [OUTPUT]: 后端重新验证权限和保护规则后的合并结果。
 * [POS]: MergeWith 固定入口，旧快照不会自动替换后重试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { upstreamFailure } from "@/lib/api/opengit";
import { bodyObject, mergeRequest, oid, type MergeContext } from "@/lib/reviews-live/api";
import { mergeItem } from "@/lib/reviews-live/projection";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function POST(request: Request, context: MergeContext) {
  try {
    const value = await mergeRequest(request, context, true); if (value instanceof Response) return value;
    if (request.headers.has("idempotency-key")) return jsonFailure(request, 400, "BAD_REQUEST", "Idempotency keys are unsupported for this operation.");
    const body = await bodyObject(request, ["head", "base", "method"]); if (body instanceof Response) return body;
    if (!oid(body.head) || !oid(body.base) || !["merge", "squash", "ff", "rebase"].includes(String(body.method))) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid merge confirmation.");
    const item = await value.client.mergeWith(value.session.token, { spec: { ...value.key, head: body.head, base: body.base }, method: body.method, enqueue: false }, value.requestId);
    return jsonSuccess(request, { item: mergeItem(item) });
  } catch (error) { return upstreamFailure(request, error); }
}
