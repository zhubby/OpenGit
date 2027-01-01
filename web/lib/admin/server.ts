/**
 * [INPUT]: 服务端当前会话、真实 Profile 与管理员数据。
 * [OUTPUT]: 账号、受保护的健康、系统配置、附件对象存储、部署快照、邮件设置、仓库与用户管理、运维和审计页面数据。
 * [POS]: 页面逐次授权，匿名跳转登录，普通用户隐藏管理资源，故障不回退样例。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { status } from "@grpc/grpc-js";
import { notFound, redirect } from "next/navigation";
import { currentSession, type Session } from "@/lib/auth/session";
import { OpenGitGrpcError, openGitClient } from "@/lib/opengit/grpc";
import { projectMailSettings } from "@/lib/mail";
import { loadAdminOperations } from "./operations";
import { projectObjectStorage } from "./object-storage";
import { projectCoreDeployment } from "./deployment";
import { readWebDeployment } from "./web-deployment";
import { projectSystemSettings } from "./settings";
import { loadAdminRepositories, type RepositoryQuery } from "./repositories";
import { loadAdminUsers, type UserQuery } from "./users";
import { assertAdministrator, liveProfile } from "./access";
import { loadAdminAudit, loadAdminHealth, loadAdminOrganization, loadAdminOrganizations, loadAdminProjects } from "./data";

function pageFailure(error: unknown): never {
  if (error instanceof OpenGitGrpcError) {
    if (error.code === status.UNAUTHENTICATED) redirect("/login");
    if ([status.PERMISSION_DENIED, status.NOT_FOUND].includes(error.code)) notFound();
  }
  throw error;
}

export async function readAccount(session: Session) {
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

export async function requireAdminSettingsPage() {
  try { await pageAdministrator(); }
  catch (error) { return pageFailure(error); }
}

export async function readAdminObjectStoragePage() {
  try {
    const session = await pageAdministrator();
    return projectObjectStorage(await openGitClient().getObjectStorageSettings(session.token));
  } catch (error) { return pageFailure(error); }
}

export async function readAdminDeploymentPage() {
  try {
    const session = await pageAdministrator();
    const core = projectCoreDeployment(await openGitClient().getDeploymentSettings(session.token));
    return { core, web: readWebDeployment() };
  } catch (error) { return pageFailure(error); }
}

export async function readAdminSettingsPage() {
  try {
    const session = await pageAdministrator();
    return projectSystemSettings(await openGitClient().getSystemSettings(session.token));
  } catch (error) { return pageFailure(error); }
}

export async function readAdminMailPage() {
  try {
    const session = await pageAdministrator();
    return projectMailSettings(await openGitClient().getMailSettings(session.token));
  } catch (error) { return pageFailure(error); }
}

export async function readAdminAuditPage(after: string) {
  try { return await loadAdminAudit((await pageAdministrator()).token, after, 50); }
  catch (error) { return pageFailure(error); }
}
export async function readAdminOrganizationsPage(input: { query?: string; after?: string; limit?: number }) {
  try { const session = await pageAdministrator(); return await loadAdminOrganizations(session.token, input); }
  catch (error) { return pageFailure(error); }
}
export async function readAdminOrganizationPage(org: string) {
  try { const session = await pageAdministrator(); return await loadAdminOrganization(session.token, org); }
  catch (error) { return pageFailure(error); }
}
export async function readAdminProjectsPage(input: { owner?: string; query?: string; after?: string; limit?: number; includeClosed?: boolean }) {
  try { const session = await pageAdministrator(); return await loadAdminProjects(session.token, input); }
  catch (error) { return pageFailure(error); }
}

export async function readAdminRepositoriesPage(input: RepositoryQuery) {
  try { return await loadAdminRepositories((await pageAdministrator()).token, input); }
  catch (error) { return pageFailure(error); }
}

export async function readAdminUsersPage(input: UserQuery) {
  try {
    const session = await pageAdministrator();
    return { ...await loadAdminUsers(session.token, input), viewer: session.login };
  } catch (error) { return pageFailure(error); }
}

export async function readAdminOperationsPage() {
  try { return await loadAdminOperations((await pageAdministrator()).token); }
  catch (error) { return pageFailure(error); }
}
