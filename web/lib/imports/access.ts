/**
 * [INPUT]: 已配置远端、有效 Web 会话和用户本人权限。
 * [OUTPUT]: 当前实例绑定的账号和已验证 gRPC 客户端。
 * [POS]: 第三方令牌管理和导入共用的本人权限检查。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { currentSession, type Session } from "@/lib/auth/session";
import { csrfFailure } from "@/lib/api/security";
import { jsonFailure } from "@/lib/api/errors";
import { openGitClient } from "@/lib/opengit/grpc";
import { account } from "./storage";

export async function authorize(session: Session) {
  const client = openGitClient();
  // 本人偏好要求未限制的个人身份，Profile 复核当前登录名。
  const [profile] = await Promise.all([client.profile(session.token), client.getUserPreferences(session.token)]);
  if (profile.login !== session.login) throw new Error("Invalid session identity");
  return { client, session, user: account(session.login) };
}
export type Access = Awaited<ReturnType<typeof authorize>>;

export async function actor(request: Request) {
  if (process.env.OPENGIT_WEB_DATA_SOURCE !== "remote") return jsonFailure(request, 404, "NOT_FOUND", "Unavailable.");
  if (new URL(request.url).search) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid options.");
  if (request.method !== "GET") {
    const denied = await csrfFailure(request);
    if (denied) return denied;
  }
  const session = await currentSession();
  if (!session) return jsonFailure(request, 401, "UNAUTHORIZED", "Sign in required.");
  return authorize(session);
}
