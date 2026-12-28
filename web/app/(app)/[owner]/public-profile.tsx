/**
 * [INPUT]: 已核实的公开个人资料、可见组织与置顶仓库。
 * [OUTPUT]: 个人简介、本人编辑入口与指向所有者和仓库的短链接。
 * [POS]: 所有者详情中的个人视图，演示模式按成员目录解析资料。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ArrowUpRight, Building2, Globe, Pin, UserRound } from "lucide-react";
import { Avatar } from "@/components/pixels";
import type { PublicProfile } from "@/lib/account/public-profile";
import { currentSession } from "@/lib/auth/session";
import { getMembers, organizations as fixtureOrganizations } from "@/lib/directory";
import { webDataMode } from "@/lib/opengit/data-source";
import { ownerHref, repositoryHref } from "@/lib/resource-routes";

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

export async function PublicProfileView({ profile }: { profile: PublicProfile }) {
  const session = webDataMode() === "remote" ? await currentSession() : null;
  const t = await getTranslations("account");
  return <div className="grid w-full gap-6 lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
    <section className="panel h-fit" aria-labelledby="public-profile-heading">
      <div className="border-b border-border p-5">
        <div className="border-4 border-card bg-card p-1 w-fit [&_svg]:size-28"><Avatar name={profile.login} /></div>
        <h1 id="public-profile-heading" className="mt-4 break-words font-pixel text-3xl font-semibold">{profile.display || profile.login}</h1>
        <p className="mt-1 text-sm text-muted-foreground">@{profile.login}</p>
        {profile.status && <p className="mt-4 border-l-2 border-primary pl-3 text-sm">{profile.status}</p>}
        {profile.bio && <p className="mt-4 whitespace-pre-wrap break-words text-sm leading-6 text-muted-foreground">{profile.bio}</p>}
        {profile.website && <a className="terminal-link mt-4 inline-flex max-w-full items-center gap-1 break-all text-sm" href={profile.website} rel="noreferrer" target="_blank">
          <Globe size={14} aria-hidden />{profile.website}<ArrowUpRight size={13} aria-hidden />
        </a>}
      </div>
      {profile.organizations.length > 0 && <div className="border-b border-border p-5">
        <h2 className="section-label"><Building2 size={16} aria-hidden />{t("organizations")}</h2>
        <div className="mt-3 flex flex-wrap gap-2">
          {profile.organizations.map(org => <Link key={org} href={ownerHref(org)} className="terminal-link">{org}</Link>)}
        </div>
      </div>}
      {session?.login.toLowerCase() === profile.login.toLowerCase() && <div className="p-5">
        <Link href="/account/preferences" className="terminal-link inline-flex items-center gap-1">
          <UserRound size={14} aria-hidden />{t("editPublicProfile")}
        </Link>
      </div>}
    </section>
    <section className="panel" aria-labelledby="pinned-heading">
      <div className="panel-heading"><h2 id="pinned-heading" className="section-label"><Pin size={16} aria-hidden />{t("pinnedRepositories")}</h2></div>
      {profile.pinned.length ? <div className="grid gap-3 p-4 sm:grid-cols-2 sm:p-5">
        {profile.pinned.map(repo => <Link key={repo.id} href={repositoryHref(repo.owner, repo.name)} className="border border-border p-4 hover:border-primary">
          <p className="break-words font-semibold text-primary">{repo.owner}/{repo.name}</p>
          {repo.description && <p className="mt-2 break-words text-sm text-muted-foreground">{repo.description}</p>}
          <p className="mt-3 text-xs text-muted-foreground">{repo.language} · {repo.branch || "main"}</p>
        </Link>)}
      </div> : <p role="status" className="p-5 text-sm text-muted-foreground">{t("noPinnedRepositories")}</p>}
    </section>
  </div>;
}
