/**
 * [INPUT]: 已认证通知分页、未读过滤、仓库事件起点及可选的导入通知上界。
 * [OUTPUT]: 可见仓库的事件与本人导入结果，两者分别按事件 ID 递增和通知 ID 递减。
 * [POS]: 保留 ListNotifications 的数字游标，导入结果只随首页返回，单独复核本人授权。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, projectEvent, requireSession, requestClient, strictNonNegativeInt, upstreamFailure, upstreamProblem } from "@/lib/api/opengit";
import type { Session } from "@/lib/auth/session";
import { authorize } from "@/lib/imports/access";
import { account, importNotices } from "@/lib/imports/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function importPage(session: Session, unread: boolean, before: string, limit: number) {
  if (!process.env.WEB_IMPORT_DB && !process.env.WEB_SESSION_DB) return {};
  try {
    const user = account(session.login);
    // 仅在有待返回的本人结果时额外核验完整个人身份，不给普通仓库轮询增加 RPC。
    if (!importNotices(user, unread, before, 1).length) return {};
    const access = await authorize(session);
    const items = importNotices(access.user, unread, before, limit + 1);
    return { imports: items.slice(0, limit), moreImports: items.length > limit };
  } catch (error) {
    // 导入存储异常不能使整个应用布局和仓库通知不可用。
    if (upstreamProblem(error).status === 403) return {};
    return { importsUnavailable: true };
  }
}

export async function GET(request: Request) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const url = new URL(request.url);
  const allowed = new Set(["after", "limit", "unread", "beforeImport"]);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1) return jsonFailure(request, 400, "BAD_REQUEST", "Unknown or repeated query parameter.");
  }
  const unreadValue = url.searchParams.get("unread");
  if (unreadValue !== null && unreadValue !== "true" && unreadValue !== "false") return jsonFailure(request, 400, "BAD_REQUEST", "Invalid unread filter.");
  const after = url.searchParams.has("after") ? strictNonNegativeInt(url.searchParams.get("after")) : "0";
  const before = url.searchParams.get("beforeImport");
  if (before !== null && (after !== "0" || !/^[1-9]\d*$/.test(before) || !strictNonNegativeInt(before))) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid import notification cursor.");
  }
  const limit = url.searchParams.has("limit") ? strictNonNegativeInt(url.searchParams.get("limit")) : "50";
  if (after === null || limit === null || BigInt(limit) < BigInt(1) || BigInt(limit) > BigInt(200)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid pagination.");
  try {
    const result = await requestClient(request).listNotifications(session.token, { after, limit, unread: unreadValue === "true" }, request.headers.get("x-request-id") ?? undefined);
    const notifications = Array.isArray(result.notifications) ? result.notifications.map(notice => ({ event: projectEvent(notice.event ?? {}), read: Boolean(notice.read) })) : [];
    const nextAfter = notifications.length ? notifications[notifications.length - 1].event.id : undefined;
    const extra = after === "0" ? await importPage(session, unreadValue === "true", before ?? "0", Number(limit)) : {};
    return jsonSuccess(request, { notifications, ...extra }, 200, nextAfter ? { nextAfter } : undefined);
  } catch (error) { return upstreamFailure(request, error); }
}
