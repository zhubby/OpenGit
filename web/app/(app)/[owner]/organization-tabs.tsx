/**
 * [INPUT]: 已校验的组织名称、当前设置分区与成员会话。
 * [OUTPUT]: 共用设置框架的组织详情、通知和成员页面，只在通知页读取邮件配置。
 * [POS]: 所有者短地址下的组织设置入口，真实模式逐次鉴权，样例模式保持只读。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { notFound } from "next/navigation";
import { LiveOrganization } from "@/components/access/organization-detail";
import { OrganizationSettings } from "@/components/access/organization-settings";
import { MemberDirectory } from "@/components/directory/member-directory";
import { organization as remoteOrganization } from "@/lib/access/data";
import { accessPage } from "@/lib/access/server";
import { getMembers, getOrganization, getTeams } from "@/lib/directory";
import { webDataMode } from "@/lib/opengit/data-source";
import { openGitClient } from "@/lib/opengit/grpc";
import type { OrganizationTab } from "@/lib/resource-routes";

export async function OrganizationPreferences({ org, tab }: { org: string; tab: OrganizationTab }) {
  if (webDataMode() === "remote") {
    const [detail, notification] = await accessPage(token => Promise.all([
      remoteOrganization(token, org),
      tab === "notifications" ? openGitClient().getOrgNotificationSettings(token, { name: org }) : undefined,
    ]));
    return <OrganizationSettings key={org + tab} organization={detail.organization} active={tab}
      canManage={detail.canManage} initialEmailEnabled={notification?.emailEnabled === true}>
      {tab === "members" && <LiveOrganization detail={detail} />}
    </OrganizationSettings>;
  }

  const organization = getOrganization(org);
  if (!organization) notFound();
  let directory;
  if (tab === "members") {
    const members = getMembers(org);
    const teams = getTeams(org);
    if (!members || !teams) notFound();
    directory = <MemberDirectory members={members} teams={teams} defaultRole={organization.defaultRole}
      repositoryCount={organization.repositoryCount} />;
  }
  return <OrganizationSettings key={org + tab} organization={organization} active={tab} canManage={false} readOnly>
    {directory}
  </OrganizationSettings>;
}
