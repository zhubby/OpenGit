/**
 * [INPUT]: MR 路径、版本上界和可选的版本内续读游标。
 * [OUTPUT]: 按后端预算分段的版本评审历史及续页信息。
 * [POS]: ListReviewHistory 固定入口，每页重新授权。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { strictNonNegativeInt, upstreamFailure } from "@/lib/api/opengit";
import { mergeRequest, queryFields, type MergeContext } from "@/lib/reviews-live/api";
import { historyPage } from "@/lib/reviews-live/projection";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request, context: MergeContext) {
  try {
    const value = await mergeRequest(request, context); if (value instanceof Response) return value;
    const query = queryFields(request, ["before", "cursor", "limit"]); const before = strictNonNegativeInt(query?.get("before") ?? "0"); const limit = strictNonNegativeInt(query?.get("limit") ?? "20"); const cursor = query?.get("cursor") ?? "";
    if (!query || before === null || limit === null || BigInt(limit) < BigInt(1) || BigInt(limit) > BigInt(200) || cursor.length > 8192 || (cursor && before !== "0")) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid history pagination.");
    return jsonSuccess(request, historyPage(await value.client.listReviewHistory(value.session.token, { ...value.key, before, limit, cursor }, value.requestId)));
  } catch (error) { return upstreamFailure(request, error); }
}
