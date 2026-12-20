/**
 * [INPUT]: 当前 MR 和用户已读取的确切源、目标提交。
 * [OUTPUT]: 当前合并预览提交及其真实检查结果。
 * [POS]: MergePreview 固定写入口，前后核对提交防止展示已变化的预览。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { upstreamFailure } from "@/lib/api/opengit";
import { bodyObject, mergeRequest, oid, type MergeContext } from "@/lib/reviews-live/api";
import { check } from "@/lib/reviews-live/projection";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function POST(request: Request, context: MergeContext) {
  try {
    const value = await mergeRequest(request, context, true); if (value instanceof Response) return value;
    if (request.headers.has("idempotency-key")) return jsonFailure(request, 400, "BAD_REQUEST", "Idempotency keys are unsupported for this operation.");
    const body = await bodyObject(request, ["head", "base"]); if (body instanceof Response) return body;
    if (!oid(body.head) || !oid(body.base)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid preview confirmation.");
    const before = await value.client.mergeStatus(value.session.token, value.key, value.requestId);
    if (before.head !== body.head || before.base !== body.base) return jsonFailure(request, 409, "CONFLICT", "The source or target has changed.");
    const preview = await value.client.mergePreview(value.session.token, value.key, value.requestId);
    const after = await value.client.mergeStatus(value.session.token, value.key, value.requestId);
    if (after.head !== body.head || after.base !== body.base) return jsonFailure(request, 409, "CONFLICT", "The source or target has changed.");
    const checks = await value.client.listChecks(value.session.token, { repo: value.key.repo, revision: preview.oid }, value.requestId);
    return jsonSuccess(request, { oid: String(preview.oid ?? ""), checks: Array.isArray(checks.checks) ? checks.checks.map(check) : [] });
  } catch (error) { return upstreamFailure(request, error); }
}
