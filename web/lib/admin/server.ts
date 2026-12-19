/**
 * [INPUT]: 服务端当前会话、真实 Profile 与管理员只读数据。
 * [OUTPUT]: 工作区账号、受保护的健康和审计页面数据。
 * [POS]: 页面逐次授权，匿名跳转登录，普通用户隐藏管理资源，故障不回退样例。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { status } from "@grpc/grpc-js";
import { notFound, redirect } from "next/navigation";
import { currentSession, type Session } from "@/lib/auth/session";
import { OpenGitGrpcError } from "@/lib/opengit/grpc";
import { assertAdministrator, liveProfile } from "./access";
import { loadAdminAudit, loadAdminHealth } from "./data";

function pageFailure(error: unknown): never {
  if (error instanceof OpenGitGrpcError) {
    if (error.code === status.UNAUTHENTICATED) redirect("/login");
    if ([status.PERMISSION_DENIED, status.NOT_FOUND].includes(error.code)) notFound();
  }
  throw error;
}

export async function readWorkspaceAccount(session: Session) {
  try { return { ...await liveProfile(session), demo: false as const }; }
  catch (error) { return pageFailure(error); }
}

async function pageAdministrator() {
  const session = await currentSession();
  if (!session) redirect("/login");
  await assertAdministrator(session);
  return session;
}

export async function readAdminHealthPage() {
  try { return await loadAdminHealth((await pageAdministrator()).token); }
  catch (error) { return pageFailure(error); }
}

export async function readAdminAuditPage(after: string) {
  try { return await loadAdminAudit((await pageAdministrator()).token, after, 50); }
  catch (error) { return pageFailure(error); }
}
