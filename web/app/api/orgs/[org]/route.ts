/**
 * [INPUT]: 当前完整个人会话、组织路径与组织资料更新请求。
 * [OUTPUT]: 当前组织成员、团队继承与默认角色，更新简介时空种子沿用现有组织图标。
 * [POS]: 组织页面聚合读取，非成员由上游拒绝。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
import { object } from "@/lib/access/validation";
import { organization } from "@/lib/access/data";
import { noQuery, orgPath } from "@/lib/access/routes";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ org: string }> }) {
  const query = noQuery(request); if (query) return query;
  const session = await requireSession(request); if (!isSession(session)) return session;
  const org = await orgPath(context.params); if (!org) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid organization path.");
  try { return jsonSuccess(request, await organization(session.token, org)); } catch (error) { return upstreamFailure(request, error); }
}

export async function PATCH(request: Request, context: { params: Promise<{ org: string }> }) {
  const csrf = await csrfFailure(request); if (csrf) return csrf;
  const query = noQuery(request); if (query) return query;
  const session = await requireSession(request); if (!isSession(session)) return session;
  const org = await orgPath(context.params); if (!org) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid organization path.");
  let value: unknown;
  try { value = await readJsonBody(request, 8192); }
  catch (error) { return jsonFailure(request, error instanceof RequestBodyTooLargeError ? 413 : 400, "BAD_REQUEST", "Invalid JSON body."); }
  const body = object(value, ["description", "avatarSeed"]);
  // UpdateOrganization 约定空串保留原图标，旧组织可以只保存简介。
  if (!body || typeof body.description !== "string" || body.description.length > 4096 ||
      typeof body.avatarSeed !== "string" || (body.avatarSeed !== "" && !/^[a-f0-9]{32}$/.test(body.avatarSeed))) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid organization details.");
  }
  try {
    const organization = await requestClient(request).updateOrganization(session.token, { org, description: body.description, avatarSeed: body.avatarSeed }, request.headers.get("x-request-id") ?? undefined);
    return jsonSuccess(request, { organization: { name: String(organization.name ?? org), description: String(organization.description ?? body.description), avatarSeed: String(organization.avatarSeed ?? body.avatarSeed) } });
  } catch (error) { return upstreamFailure(request, error); }
}

export async function POST(request: Request, context: { params: Promise<{ org: string }> }) {
  const csrf = await csrfFailure(request); if (csrf) return csrf;
  const session = await requireSession(request); if (!isSession(session)) return session;
  const org = await orgPath(context.params); if (!org) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid organization path.");
  let value: unknown; try { value = await readJsonBody(request, 4096); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Invalid JSON body."); }
  const body = object(value, ["action", "name"]);
  if (!body || body.action !== "rename" || typeof body.name !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(body.name)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid rename request.");
  try { const result = await requestClient(request).renameOrganization(session.token, { org, name: body.name }, request.headers.get("x-request-id") ?? undefined); return jsonSuccess(request, { organization: { name: String(result.name ?? body.name), description: String(result.description ?? ""), avatarSeed: String(result.avatarSeed ?? result.avatar_seed ?? "") } }); }
  catch (error) { return upstreamFailure(request, error); }
}

export async function DELETE(request: Request, context: { params: Promise<{ org: string }> }) {
  const csrf = await csrfFailure(request); if (csrf) return csrf;
  const session = await requireSession(request); if (!isSession(session)) return session;
  const org = await orgPath(context.params); if (!org) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid organization path.");
  try { await requestClient(request).deleteOrganization(session.token, { name: org }, request.headers.get("x-request-id") ?? undefined); return new Response(null, { status: 204 }); }
  catch (error) { return upstreamFailure(request, error); }
}
