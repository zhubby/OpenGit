/**
 * [INPUT]: 当前加密会话和用户令牌对应的实时 OpenGit Profile。
 * [OUTPUT]: 经重新校验的用户资料与头像种子或脱敏认证、权限错误。
 * [POS]: 菜单、Admin 页面与 BFF 共用权限边界，不信任会话内缓存的 admin 属性。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { status } from "@grpc/grpc-js";
import type { Session } from "@/lib/auth/session";
import { OpenGitGrpcError, openGitClient } from "@/lib/opengit/grpc";

export async function liveProfile(session: Session, requestId?: string) {
  const profile = await openGitClient().profile(session.token, requestId);
  if (profile.disabled === true || profile.login !== session.login) throw new OpenGitGrpcError(status.UNAUTHENTICATED);
  return { login: session.login, avatarSeed: typeof profile.avatarSeed === "string" ? profile.avatarSeed : "", display: typeof profile.display === "string" && profile.display ? profile.display : session.login, admin: profile.admin === true };
}

export async function assertAdministrator(session: Session, requestId?: string) {
  const profile = await liveProfile(session, requestId);
  if (!profile.admin) throw new OpenGitGrpcError(status.PERMISSION_DENIED);
  return profile;
}
