/**
 * [INPUT]: 所有者短路径、可选组织标签、当前会话和可见仓库。
 * [OUTPUT]: 个人资料与其名下公开仓库、组织概览、组织详情设置、通知或成员页面，以及对应的双语标题。
 * [POS]: 个人和组织共用的唯一详情入口，组织管理标签独立鉴权。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { status } from "@grpc/grpc-js";
import { cache } from "react";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { OrganizationOverview, OwnerRepositories } from "@/components/access/organization-overview";
import { organizationOverview } from "@/lib/access/data";
import { accessPage } from "@/lib/access/server";
import { readPublicProfile } from "@/lib/account/public-profile";
import { getMembers, getOrganization } from "@/lib/directory";
import { readRepositories, readRepositoryOwnerKind, webDataMode } from "@/lib/opengit/data-source";
import { OpenGitGrpcError } from "@/lib/opengit/grpc";
import { isOrganizationTab, parseOwnerSegment } from "@/lib/resource-routes";
import { OrganizationPreferences } from "./organization-tabs";
import { fixtureProfile, PublicProfileView } from "./public-profile";

type Props = {
  params: Promise<{ owner: string }>;
  searchParams: Promise<{ tab?: string | string[] }>;
};

async function ownerRoute({ params, searchParams }: Props) {
  const [{ owner }, { tab }] = await Promise.all([params, searchParams]);
  const name = parseOwnerSegment(owner);
  if (!name || (tab !== undefined && !isOrganizationTab(tab))) notFound();
  return { name, tab } as const;
}

async function readIdentity(owner: string) {
  if (webDataMode() === "fixtures") {
    const organization = getOrganization(owner);
    if (organization) return { kind: "organization" as const, organization, members: getMembers(owner) ?? [] };
    const profile = fixtureProfile(owner);
    return profile ? { kind: "user" as const, profile } : null;
  }

  return accessPage(async token => {
    try {
      const profile = await readPublicProfile(token, owner);
      if (profile.login !== owner) notFound();
      return { kind: "user" as const, profile };
    } catch (error) {
      // 受限令牌可能没有公开资料权限，组织成员资格仍须由组织接口单独确认。
      if (!(error instanceof OpenGitGrpcError && [status.NOT_FOUND, status.PERMISSION_DENIED].includes(error.code))) throw error;
    }
    const detail = await organizationOverview(token, owner);
    return detail ? { kind: "organization" as const, ...detail } : null;
  });
}

const readOverview = cache(async (name: string) => {
  const identity = await readIdentity(name);
  const repositories = (await readRepositories()).filter(repo => repo.owner === name);
  if (identity?.kind === "user") {
    // 本人和协作者也只能在个人详情看到公开仓库。
    const publicRepositories = repositories.filter(repo => repo.visibility === "PUBLIC")
      .sort((a, b) => (Date.parse(b.updated) || 0) - (Date.parse(a.updated) || 0));
    return { ...identity, repositories: publicRepositories };
  }
  // 查不到公开资料也可能是账号停用。仅在存在可见仓库且确认所有者为组织时展示外部视图。
  if (!identity && (!repositories.length || await readRepositoryOwnerKind(repositories[0]) !== "organization")) notFound();
  return { kind: "organization" as const, detail: identity, repositories };
});

export async function generateMetadata(props: Props) {
  const { name, tab } = await ownerRoute(props);
  if (!tab && (await readOverview(name)).kind === "user") {
    const t = await getTranslations("account");
    return { title: `${t("publicProfile")} · ${name}` };
  }
  const t = await getTranslations("directory");
  const titles = { settings: "organization_settings_title", notifications: "organization_notifications_title", members: "members_title", teams: "teams_title" } as const;
  const key = tab ? titles[tab] : "organization_page_title";
  return { title: t(key, { org: name }) };
}

export default async function OwnerPage(props: Props) {
  const { name, tab } = await ownerRoute(props);
  if (tab) return <OrganizationPreferences org={name} tab={tab} />;

  const owner = await readOverview(name);
  if (owner.kind === "user") return <PublicProfileView profile={owner.profile} repositories={owner.repositories} />;
  const { detail, repositories } = owner;
  if (detail) return <OrganizationOverview organization={detail.organization} repositories={repositories} members={detail.members} />;
  return <div className="org-overview">
    <h1 className="org-overview-title">{name}</h1>
    <OwnerRepositories repositories={repositories} />
  </div>;
}
