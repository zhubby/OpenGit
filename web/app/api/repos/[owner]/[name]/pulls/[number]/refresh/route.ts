/**
 * [INPUT]: 跨仓 MR 作者确认的 Fork 提交及当前快照版本。
 * [OUTPUT]: 向目标仓库公开的新快照，权限与版本由后端验证。
 * [POS]: RefreshCrossMerge 固定入口，目标仓库读者不能主动取私有 Fork。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { positiveInt, upstreamFailure } from "@/lib/api/opengit";
import { bodyObject, mergeRequest, oid, type MergeContext } from "@/lib/reviews-live/api";
import { mergeItem } from "@/lib/reviews-live/projection";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function POST(request: Request, context: MergeContext) {
  try {
    const value = await mergeRequest(request, context, true); if (value instanceof Response) return value;
    if (request.headers.has("idempotency-key")) return jsonFailure(request, 400, "BAD_REQUEST", "Idempotency keys are unsupported for this operation.");
    const body = await bodyObject(request, ["version", "head"]); if (body instanceof Response) return body;
    if (typeof body.version !== "string" || !positiveInt(body.version) || !oid(body.head)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid snapshot update.");
    const item = await value.client.refreshCrossMerge(value.session.token, { ...value.key, version: body.version, head: body.head }, value.requestId);
    return jsonSuccess(request, { item: mergeItem(item) });
  } catch (error) { return upstreamFailure(request, error); }
}
