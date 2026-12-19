/**
 * [INPUT]: 已认证通知分页、未读过滤和十进制游标。
 * [OUTPUT]: 按当前仓库可见性过滤的通知安全摘要与后续游标。
 * [POS]: ListNotifications BFF 入口，拒绝重复或未知查询条件。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, projectEvent, requireSession, requestClient, strictNonNegativeInt, upstreamFailure } from "@/lib/api/opengit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const url = new URL(request.url);
  const allowed = new Set(["after", "limit", "unread"]);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1) return jsonFailure(request, 400, "BAD_REQUEST", "Unknown or repeated query parameter.");
  }
  const unreadValue = url.searchParams.get("unread");
  if (unreadValue !== null && unreadValue !== "true" && unreadValue !== "false") return jsonFailure(request, 400, "BAD_REQUEST", "Invalid unread filter.");
  const after = url.searchParams.has("after") ? strictNonNegativeInt(url.searchParams.get("after")) : "0";
  const limit = url.searchParams.has("limit") ? strictNonNegativeInt(url.searchParams.get("limit")) : "50";
  if (after === null || limit === null || BigInt(limit) < BigInt(1) || BigInt(limit) > BigInt(200)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid pagination.");
  try {
    const result = await requestClient(request).listNotifications(session.token, { after, limit, unread: unreadValue === "true" }, request.headers.get("x-request-id") ?? undefined);
    const notifications = Array.isArray(result.notifications) ? result.notifications.map(notice => ({ event: projectEvent(notice.event ?? {}), read: Boolean(notice.read) })) : [];
    const nextAfter = notifications.length ? notifications[notifications.length - 1].event.id : undefined;
    return jsonSuccess(request, { notifications }, 200, nextAfter ? { nextAfter } : undefined);
  } catch (error) { return upstreamFailure(request, error); }
}
