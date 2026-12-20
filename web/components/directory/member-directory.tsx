/**
 * [INPUT]: 组织成员、团队继承关系和权限默认值。
 * [OUTPUT]: 当前语言的可筛选的成员与团队只读目录。
 * [POS]: 组织成员页面的客户端交互，不执行成员变更。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

"use client";

import { useTranslations } from "next-intl";
import { DisplayTime } from "@/components/localized-data";
import { useMemo, useState } from "react";
import { Check, ChevronRight, Filter, UsersRound } from "lucide-react";
import type { OrgMember, Team } from "@/lib/directory";
import { roleNames } from "@/lib/directory";
import { Avatar } from "@/components/pixels";

export function MemberDirectory({ members, teams, defaultRole }: {
  members: OrgMember[];
  teams: Team[];
  defaultRole: number;
}) {
  const t = useTranslations("directory");
  const [query, setQuery] = useState("");
  const [team, setTeam] = useState("all");
  const filtered = useMemo(() => members.filter((member) => {
    const haystack = [member.login, member.display, member.role, ...member.teams].join(" ").toLowerCase();
    return haystack.includes(query.trim().toLowerCase()) && (team === "all" || member.teams.includes(team));
  }), [members, query, team]);

  return <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
    <section className="panel" aria-label={t("organization_members")}>
      <header className="panel-heading">
        <h2 className="section-label"><UsersRound aria-hidden />{t("members")} <span className="text-[var(--amber)]">{filtered.length}/{members.length}</span></h2>
        <span className="text-xs text-muted-foreground">{t("read_only")}</span>
      </header>
      <div className="flex flex-wrap gap-3 border-b border-border p-4">
        <label className="panel flex min-w-48 flex-1 items-center gap-2 px-3 focus-within:border-primary">
          <Filter size={15} className="text-primary" aria-hidden />
          <span className="sr-only">{t("filter_members")}</span>
          <input aria-label={t("filter_members")} value={query} onChange={(event) => setQuery(event.target.value)}
            placeholder={t("filter_login_name_or_team")} className="min-w-0 flex-1 bg-transparent py-2 text-xs outline-none" />
        </label>
        <select aria-label={t("filter_by_team")} value={team} onChange={(event) => setTeam(event.target.value)} className="panel px-3 text-xs">
          <option value="all">{t("all_teams")}</option>
          {teams.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
        </select>
      </div>
      {filtered.map((member) => <article key={member.login} className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-4 last:border-0 sm:px-5">
        <Avatar name={member.login} />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold">{member.display} <span className="font-normal text-muted-foreground">@{member.login}</span></h3>
          <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span>{t("role_" + member.role)}</span><span>{member.teams.length ? member.teams.join(" · ") : t("no_team")}</span><span><DisplayTime value={member.lastActive} /></span>
          </p>
        </div>
        <span className={member.status === "active" ? "border border-primary px-2 py-1 text-xs text-primary" : "border border-[var(--amber)] px-2 py-1 text-xs text-[var(--amber)]"}>{t("status_" + member.status)}</span>
      </article>)}
      {!filtered.length && <p role="status" className="p-6 text-sm text-muted-foreground">{t("no_members_match_this_filter")}</p>}
    </section>
    <section className="panel" aria-label={t("organization_teams")}>
      <header className="panel-heading"><h2 className="section-label"><UsersRound aria-hidden />{t("teams")}</h2><span className="text-xs text-muted-foreground">{t("inheritance")}</span></header>
      <div className="p-4 text-xs text-muted-foreground">{t("default_repo_role", {role: t("role_" + roleNames[defaultRole])})}</div>
      {teams.map((item) => <details key={item.name} className="group border-t border-border p-4" open={item.name === teams[0]?.name}>
        <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-semibold"><ChevronRight size={15} className="group-open:rotate-90" aria-hidden />{item.name}<span className="ml-auto text-xs text-muted-foreground">{t("member_count", {count: item.members.length})}</span></summary>
        <p className="mt-3 text-xs leading-5 text-muted-foreground">{item.description}</p>
        <div className="mt-3 flex flex-wrap gap-2">{item.members.map((login) => <span key={login} className="border border-border px-2 py-1 text-xs">@{login}</span>)}</div>
        <p className="mt-3 flex items-center gap-2 text-xs text-primary"><Check size={14} aria-hidden />{item.grants.map(role => t("role_" + role)).join(" · ")}</p>
      </details>)}
    </section>
  </div>;
}
