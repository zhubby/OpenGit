/**
 * [INPUT]: 真实会话、仓库事件 ID 或带 import 前缀的导入通知 ID 和 CSRF 证明。
 * [OUTPUT]: 单条或全部通知持久化已读后的空响应，0 同时处理两类通知。
 * [POS]: 单条导入结果复核本人身份，全部已读先等待上游完整个人权限检查成功。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { csrfFailure, readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
import { jsonFailure, noContent } from "@/lib/api/errors";
import { isSession, requestClient, requireSession, strictNonNegativeInt, upstreamFailure } from "@/lib/api/opengit";
import { authorize } from "@/lib/imports/access";
import { account, markImportRead } from "@/lib/imports/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const csrf = await csrfFailure(request);
  if (csrf) return csrf;

  const session = await requireSession(request);
  if (!isSession(session)) return session;

  let body: unknown;
  try { body = await readJsonBody(request); }
  catch (error) { if (error instanceof RequestBodyTooLargeError) return jsonFailure(request, 413, "BAD_REQUEST", error.message); return jsonFailure(request, 400, "BAD_REQUEST", "The request body must be JSON."); }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Only a notification id is accepted.");
  }
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== "id") {
    return jsonFailure(request, 400, "BAD_REQUEST", "Only a notification id is accepted.");
  }
  const id = (body as { id?: unknown }).id;
  if (typeof id !== "string" || !/^(?:0|(?:import:)?[1-9][0-9]{0,18})$/.test(id) || !strictNonNegativeInt(id.replace(/^import:/, ""))) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid notification id.");
  }

  try {
    if (id.startsWith("import:")) {
      const access = await authorize(session);
      markImportRead(access.user, id);
      return noContent(request);
    }
    await requestClient(request).markRead(
      session.token,
      { id },
      request.headers.get("x-request-id") ?? undefined,
    );
    if (id === "0" && (process.env.WEB_IMPORT_DB || process.env.WEB_SESSION_DB)) markImportRead(account(session.login), id);
    return noContent(request);
  } catch (error) {
    return upstreamFailure(request, error);
  }
}
