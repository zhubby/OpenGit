/**
 * [INPUT]: 当前会话、项目所有者和直接组织成员关系。
 * [OUTPUT]: 本人或组织成员的项目访问上下文，管理操作限本人和直接组织所有者。
 * [POS]: 目录和看板的服务端显示条件，读写仍由 Core 独立鉴权。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { notFound, redirect } from "next/navigation";
import { organizationOverview } from "@/lib/access/data";
import { currentSession } from "@/lib/auth/session";
import { getMembers, getOrganization } from "@/lib/directory";
import { webDataMode } from "@/lib/opengit/data-source";

export async function projectSession() {
  if (webDataMode() === "fixtures") return { login: "alice", token: null };
  const session = await currentSession();
  if (!session) redirect("/login");
  return { login: session.login, token: session.token };
}

export async function projectAccess({ login, token }: Awaited<ReturnType<typeof projectSession>>, owner: string) {
  if (!owner || owner === login) return { canManage: true, organization: false };
  const members = token === null
    ? (getOrganization(owner) && getMembers(owner))
    : (await organizationOverview(token, owner))?.members;
  const member = members?.find(row => row.login === login && !("team" in row && row.team));
  if (!member) notFound();
  return { canManage: member.role === "owner", organization: true };
}
