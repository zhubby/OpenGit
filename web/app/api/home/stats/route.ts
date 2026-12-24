/**
 * [INPUT]: 当前会话与固定的主页统计查询参数。
 * [OUTPUT]: P2-2 服务端聚合统计投影，不暴露任意 RPC 或上游错误细节。
 * [POS]: 个人主页统计 BFF，只读且不接受仓库列表。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { requireSession, isSession, strictNonNegativeInt, upstreamFailure } from "@/lib/api/opengit";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { openGitClient } from "@/lib/opengit/grpc";
import { projectHomeStats } from "@/lib/home-stats";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const allowed = new Set(["windowDays", "bucketDays", "timezone", "language"]);

export async function GET(request: Request) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const query = new URL(request.url).searchParams;
  if ([...query.keys()].some(key => !allowed.has(key)) || [...allowed].some(key => query.getAll(key).length > 1)) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Unsupported home statistics query.");
  }
  const windowDays = query.get("windowDays") ?? "90";
  const bucketDays = query.get("bucketDays") ?? "1";
  const timezone = query.get("timezone") ?? "UTC";
  const language = query.get("language") ?? "";
  if (!strictNonNegativeInt(windowDays) || !strictNonNegativeInt(bucketDays) || !["1", "7", "30"].includes(bucketDays) ||
    BigInt(windowDays) < BigInt("1") || BigInt(windowDays) > BigInt("365") || timezone !== "UTC" || language.length > 64 || /[\u0000-\u001f\u007f-\u009f]/.test(language)) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid home statistics query.");
  }
  try {
    const result = await openGitClient().getHomeStats(session.token, { windowDays, bucketDays, timezone, language });
    return jsonSuccess(request, projectHomeStats(result));
  } catch (error) { return upstreamFailure(request, error); }
}
