/**
 * [INPUT]: 本人会话、同源 CSRF 请求和公开资料字段。
 * [OUTPUT]: 当前账号资料的严格读取与更新投影。
 * [POS]: P2-1 本人资料编辑 BFF，仅调用固定资料 RPC。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { requireSession, isSession, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { openGitClient } from "@/lib/opengit/grpc";
import { profilePatch, projectPublicProfile } from "@/lib/account/public-profile";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const session = await requireSession(request); if (!isSession(session)) return session;
  try { return jsonSuccess(request, projectPublicProfile(await openGitClient().getPublicProfile(session.token, { login: session.login }))); }
  catch (error) { return upstreamFailure(request, error); }
}
export async function PATCH(request: Request) {
  const session = await requireSession(request); if (!isSession(session)) return session;
  const security = await csrfFailure(request); if (security) return security;
  let body: unknown;
  try { body = await readJsonBody(request, 8192); } catch (error) { return jsonFailure(request, error instanceof RequestBodyTooLargeError ? 413 : 400, "BAD_REQUEST", "A valid bounded JSON body is required."); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return jsonFailure(request, 400, "BAD_REQUEST", "Profile fields are invalid.");
  const patch = profilePatch(body as Record<string, unknown>);
  if (!patch) return jsonFailure(request, 400, "BAD_REQUEST", "Profile fields are invalid.");
  try { return jsonSuccess(request, projectPublicProfile(await openGitClient().updatePublicProfile(session.token, patch))); }
  catch (error) { return upstreamFailure(request, error); }
}
