/**
 * [INPUT]: 当前会话、组织路径与组织邮件通知设置。
 * [OUTPUT]: 组织成员可读、所有者可写的通知设置 BFF。
 * [POS]: 组织设置页的固定 Web API，权限最终由 OpenGit 核心复核。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
import { noQuery, orgPath, requestId } from "@/lib/access/routes";
import { object } from "@/lib/access/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ org: string }> }) {
  const query = noQuery(request);
  if (query) return query;
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const org = await orgPath(context.params);
  if (!org) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid organization path.");
  try {
    const value = await requestClient(request).getOrgNotificationSettings(session.token, { name: org }, requestId(request));
    return jsonSuccess(request, { emailEnabled: value.emailEnabled === true });
  } catch (error) { return upstreamFailure(request, error); }
}

export async function PATCH(request: Request, context: { params: Promise<{ org: string }> }) {
  const csrf = await csrfFailure(request);
  if (csrf) return csrf;
  const query = noQuery(request);
  if (query) return query;
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const org = await orgPath(context.params);
  if (!org) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid organization path.");
  let value: unknown;
  try { value = await readJsonBody(request, 1024); }
  catch (error) { return jsonFailure(request, error instanceof RequestBodyTooLargeError ? 413 : 400, "BAD_REQUEST", "Invalid JSON body."); }
  const body = object(value, ["emailEnabled"]);
  if (!body || typeof body.emailEnabled !== "boolean") return jsonFailure(request, 400, "BAD_REQUEST", "Invalid organization notification settings.");
  try {
    const result = await requestClient(request).updateOrgNotificationSettings(session.token, { org, emailEnabled: body.emailEnabled }, requestId(request));
    return jsonSuccess(request, { emailEnabled: result.emailEnabled === true });
  } catch (error) { return upstreamFailure(request, error); }
}
