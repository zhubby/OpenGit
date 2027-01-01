/**
 * [INPUT]: 当前身份、已核实的公开个人资料、可见组织的图标种子及个人名下的公开仓库。
 * [OUTPUT]: 个人简介、带图标的组织列表、仅本人可见的项目和编辑入口、按更新时间排列的公开仓库列表。
 * [POS]: 所有者详情中的个人视图，演示模式按成员目录解析资料。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ArrowUpRight, Building2, FolderGit2, Globe, UserRound } from "lucide-react";
import { RepoRow } from "@/components/app-shell";
import { OrganizationIcon } from "@/components/organization-icon";
import { Avatar } from "@/components/pixels";
import { OwnerProjectsLink } from "@/components/projects/owner-projects-link";
import { organizations as readOrganizations } from "@/lib/access/data";
import type { PublicProfile } from "@/lib/account/public-profile";
import { currentSession } from "@/lib/auth/session";
import { getMembers, organizations as fixtureOrganizations } from "@/lib/directory";
import { webDataMode } from "@/lib/opengit/data-source";
import type { Repo } from "@/lib/fixtures";
import { ownerHref } from "@/lib/resource-routes";

export function fixtureProfile(login: string): PublicProfile | null {
  const memberships = fixtureOrganizations.flatMap(organization => (getMembers(organization.name) ?? [])
    .filter(member => member.login === login)
    .map(member => ({ organization: organization.name, member })));
  const member = memberships[0]?.member;
  if (!member) return null;
  return {
    login,
    display: member.display,
    avatarSeed: "",
    bio: "",
    status: "",
    statusExpires: "0",
    website: "",
    organizations: memberships.map(item => item.organization),
    pinned: [],
    version: "1",
  };
}

export async function PublicProfileView({ profile, repositories }: { profile: PublicProfile; repositories: Repo[] }) {
  const demo = webDataMode() === "fixtures";
  const session = demo ? null : await currentSession();
  const own = (demo ? "alice" : session?.login)?.toLowerCase() === profile.login.toLowerCase();
  // 目录只补充图标，成员关系以公开资料为准。目录不可用时按组织名绘制。
  const directory = demo ? fixtureOrganizations
    : session && profile.organizations.length ? await readOrganizations(session.token).catch(() => []) : [];
  const iconSeeds = new Map(directory.map(org => [org.name, org.avatarSeed]));
  const t = await getTranslations("account");
  return <div className="grid w-full grid-cols-1 items-start gap-6 [overflow-wrap:anywhere] lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
    <section className="panel h-fit" aria-labelledby="public-profile-heading">
      <div className="border-b border-border p-5">
        <div className="border-4 border-card bg-card p-1 w-fit [&_svg]:size-28"><Avatar name={profile.login} /></div>
        <h1 id="public-profile-heading" className="mt-4 break-words font-pixel text-3xl font-semibold">{profile.display || profile.login}</h1>
        <p className="mt-1 text-sm text-muted-foreground">@{profile.login}</p>
        {own && <div className="mt-4 grid"><OwnerProjectsLink owner={profile.login} /></div>}
        {profile.status && <p className="mt-4 border-l-2 border-primary pl-3 text-sm">{profile.status}</p>}
        {profile.bio && <p className="mt-4 whitespace-pre-wrap break-words text-sm leading-6 text-muted-foreground">{profile.bio}</p>}
        {profile.website && <a className="terminal-link mt-4 inline-flex max-w-full items-center gap-1 break-all text-sm" href={profile.website} rel="noreferrer" target="_blank">
          <Globe size={14} aria-hidden />{profile.website}<ArrowUpRight size={13} aria-hidden />
        </a>}
      </div>
      {profile.organizations.length > 0 && <div className="border-b border-border p-5">
        <h2 id="profile-organizations-heading" className="section-label"><Building2 size={16} aria-hidden />{t("organizations")}</h2>
        <ul aria-labelledby="profile-organizations-heading" className="mt-3 grid gap-1">
          {profile.organizations.map(org => <li key={org}>
            <Link href={ownerHref(org)} className="terminal-link -mx-2 flex min-h-10 items-center gap-2.5 px-2 hover:bg-muted focus-visible:bg-muted [&>svg]:size-6 [&>svg]:shrink-0">
              <OrganizationIcon name={org} seed={iconSeeds.get(org)} />
              <span className="min-w-0">{org}</span>
            </Link>
          </li>)}
        </ul>
      </div>}
      {session && own && <div className="p-5">
        <Link href="/account/preferences" className="terminal-link inline-flex items-center gap-1">
          <UserRound size={14} aria-hidden />{t("editPublicProfile")}
        </Link>
      </div>}
    </section>
    <section className="panel min-w-0" aria-labelledby="public-repositories-heading">
      <header className="panel-heading">
        <h2 id="public-repositories-heading" className="section-label">
          <FolderGit2 size={16} aria-hidden />{t("publicRepositories")}
        </h2>
        <span className="text-xs tabular-nums text-muted-foreground">{repositories.length}</span>
      </header>
      {repositories.map(repo => <RepoRow key={repo.name} repo={repo} />)}
      {!repositories.length && <p role="status" className="p-5 text-sm text-muted-foreground">{t("noPublicRepositories")}</p>}
    </section>
  </div>;
}
