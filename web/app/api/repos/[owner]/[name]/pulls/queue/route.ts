/**
 * [INPUT]: 当前会话、仓库路径和合并队列游标或队列操作。
 * [OUTPUT]: 脱敏队列、下一页位置和当前维护能力，取消或重试成功仅返回 204。
 * [POS]: ListMergeQueue/CancelMerge/RetryMerge 的固定 BFF 边界。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess, noContent, requestId } from "@/lib/api/errors";
import { isSession, repoName, requireSession, requestClient, strictNonNegativeInt, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody } from "@/lib/api/security";
import { queryFields } from "@/lib/reviews-live/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ owner: string; name: string }> };
const text = (value: unknown) => typeof value === "string" ? value : String(value ?? "");
function project(value: Record<string, unknown>) {
  return {
    number: text(value.number), method: text(value.method), head: text(value.head), created: text(value.created),
    state: text(value.state), failures: text(value.failures), reason: text(value.reason), retryAt: text(value.retryAt ?? value.retry_at),
  };
}
function body(value: unknown): { number: string; action: "cancel" | "retry" } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  if (Object.keys(item).some(key => !["number", "action"].includes(key)) || typeof item.number !== "string" || !/^[1-9]\d{0,18}$/.test(item.number) || !["cancel", "retry"].includes(String(item.action))) return null;
  return { number: item.number, action: item.action as "cancel" | "retry" };
}

export async function GET(request: Request, context: Context) {
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name } = await context.params; const repo = repoName(owner, name); const query = queryFields(request, ["after", "limit"]);
  if (!repo || !query) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid merge queue query.");
  const after = query.get("after") ?? "";
  const limit = strictNonNegativeInt(query.get("limit") ?? "50");
  if (after && !/^[1-9]\d*:[1-9]\d*$/.test(after) || limit === null || BigInt(limit) < BigInt(1) || BigInt(limit) > BigInt(200)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid merge queue pagination.");
  try {
    const client = requestClient(request);
    const id = requestId(request);
    const result = await client.listMergeQueue(session.token, { repo, after, limit }, id);
    const entries = Array.isArray(result.entries) ? result.entries.map(value => project(value as Record<string, unknown>)) : [];
    // 空队列无需额外能力查询。查询失败只关闭维护入口，写入仍由 Core 逐次授权。
    const capabilities = entries.length ? await client.getCapabilities(session.token, { repo }, id).catch(() => null) : null;
    const canManage = Number(capabilities?.role) >= 4 && Array.isArray(capabilities?.capabilities)
      && capabilities.capabilities.includes("reviews.write");
    return jsonSuccess(request, { entries }, 200, { next: text(result.next) || null, canManage });
  } catch (error) { return upstreamFailure(request, error); }
}

export async function POST(request: Request, context: Context) {
  const denied = await csrfFailure(request); if (denied) return denied;
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name } = await context.params; const repo = repoName(owner, name); if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path.");
  let parsed: { number: string; action: "cancel" | "retry" } | null = null;
  try { parsed = body(await readJsonBody(request, 8192)); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Invalid merge queue body."); }
  if (!parsed) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid merge queue body.");
  try {
    const input = { repo, number: parsed.number };
    if (parsed.action === "cancel") await requestClient(request).cancelMerge(session.token, input, request.headers.get("x-request-id") ?? undefined);
    else await requestClient(request).retryMerge(session.token, input, request.headers.get("x-request-id") ?? undefined);
    return noContent(request);
  } catch (error) { return upstreamFailure(request, error); }
}
