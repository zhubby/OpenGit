/**
 * [INPUT]: 已认证会话和规范化个人登录名。
 * [OUTPUT]: 公开资料和当前会话可见的置顶仓库。
 * [POS]: P2-1 公开个人资料 BFF，禁止匿名和任意 RPC 转发。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { requireSession, isSession, pathPart, upstreamFailure } from "@/lib/api/opengit";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { openGitClient } from "@/lib/opengit/grpc";
import { projectPublicProfile } from "@/lib/account/public-profile";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ login: string }> }) {
  const session = await requireSession(request); if (!isSession(session)) return session;
  const login = pathPart((await context.params).login); if (!login) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid account name.");
  try { return jsonSuccess(request, projectPublicProfile(await openGitClient().getPublicProfile(session.token, { login }))); }
  catch (error) { return upstreamFailure(request, error); }
}
