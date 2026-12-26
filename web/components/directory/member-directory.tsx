/**
 * [INPUT]: 组织成员、团队继承关系和权限默认值。
 * [OUTPUT]: 演示成员筛选、选择、团队与权限摘要。
 * [POS]: 组织成员页面的客户端交互，不执行成员变更。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

"use client";

import { useTranslations } from "next-intl";
import { DisplayTime } from "@/components/localized-data";
import { useMemo, useState } from "react";
import { Check, ChevronRight, Filter, ShieldAlert, UsersRound } from "lucide-react";
import type { OrgMember, Team } from "@/lib/directory";
import { roleNames } from "@/lib/directory";
import { Avatar } from "@/components/pixels";

export function MemberDirectory({ members, teams, defaultRole, repositoryCount = 0, settingsHref }: {
  members: OrgMember[];
  teams: Team[];
  defaultRole: number;
  repositoryCount?: number;
  settingsHref?: string;
}) {
  const t = useTranslations("directory");
  const [query, setQuery] = useState("");
  const [team, setTeam] = useState("all");
  const [selected, setSelected] = useState<string[]>([]);
  const filtered = useMemo(() => members.filter((member) => {
    const haystack = [member.login, member.display, member.role, ...member.teams].join(" ").toLowerCase();
    return haystack.includes(query.trim().toLowerCase()) && (team === "all" || member.teams.includes(team));
  }), [members, query, team]);
  const activeCount = members.filter(member => member.status === "active").length;
  const defaultRoleName = roleNames[defaultRole] ?? "none";
  function toggleSelected(login: string) {
    setSelected(current => current.includes(login) ? current.filter(item => item !== login) : [...current, login]);
  }

  return <div className="org-members-content">
    <section className="org-members-grid" aria-label={t("organization_members")}>
      <div className="panel org-members-main">
        <header className="org-members-panel-heading">
          <h2 className="section-label"><UsersRound aria-hidden />{t("members")} <span className="org-members-count">{filtered.length}/{members.length}</span></h2>
          <span className="org-members-panel-meta">{t("read_only")}</span>
      </header>
        <div className="org-members-panel-summary"><span>{t("member_count", { count: members.length })} · {t("active_members_summary", { count: activeCount })}</span><span>{t("last_synced")}</span></div>
        <div className="org-members-toolbar">
          <label className="org-members-search"><Filter size={15} aria-hidden />
          <span className="sr-only">{t("filter_members")}</span>
          <input aria-label={t("filter_members")} value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("filter_login_name_or_team")} /></label>
          <select aria-label={t("filter_by_team")} value={team} onChange={(event) => setTeam(event.target.value)} className="org-members-select">
          <option value="all">{t("all_teams")}</option>
          {teams.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
          </select>
        </div>
        <div className="org-members-list-head" aria-hidden="true"><span></span><span>{t("members")}</span><span>{t("role")}</span><span>{t("teams")}</span><span>{t("status_active")}</span><span></span></div>
        <div className="org-members-list">
          {filtered.map((member) => { const checked = selected.includes(member.login); return <article key={member.login} className={`org-member-row${checked ? " is-selected" : ""}`}>
            <span className="org-member-check"><input type="checkbox" checked={checked} onChange={() => toggleSelected(member.login)} aria-label={t("select_member", { login: member.login })} /></span>
            <div className="org-member-person"><Avatar name={member.login} /><div className="min-w-0"><h3>{member.display}</h3><p>@{member.login} · <DisplayTime value={member.lastActive} /></p></div></div>
            <div className={`org-member-role${member.role === "owner" ? " is-owner" : ""}`}><span>{t("role_" + member.role)}</span><small>{member.role === "owner" ? t("organization_admin") : t("default_role_short", { role: t("role_" + defaultRoleName) })}</small></div>
            <div className="org-member-teams">{member.teams.length ? member.teams.map(item => <span key={item}>{item}</span>) : <span className="is-empty">{t("no_team")}</span>}</div>
            <div className={`org-member-status${member.status === "invited" ? " is-invited" : ""}`}><i aria-hidden></i>{t("status_" + member.status)}</div><span className="org-member-more" aria-hidden>···</span>
          </article>; })}
          {!filtered.length && <p role="status" className="org-members-empty">{t("no_members_match_this_filter")}</p>}
        </div>
        <footer className="org-members-bulk"><span>{t("selected_members", { count: selected.length })}</span><span className={selected.length ? "text-primary" : "text-muted-foreground"}>{t("bulk_actions")}　›</span></footer>
      </div>
      <aside className="panel org-members-side" aria-label={t("organization_teams")}>
        <section className="org-members-side-block"><header className="org-members-side-heading"><h2>{t("teams_and_inheritance")}</h2>{settingsHref ? <a href={settingsHref}>{t("manage_teams")}　›</a> : <span>{t("inheritance")}</span>}</header>
          {teams.map((item) => <details key={item.name} className="org-team" open={item.name === teams[0]?.name}><summary><ChevronRight size={15} aria-hidden /><span>{item.name}</span><small>{t("member_count", { count: item.members.length })}</small></summary><p>{item.description}</p><div className="org-team-members">{item.members.map(login => <span key={login}>@{login}</span>)}</div><p className="org-team-grants"><Check size={14} aria-hidden />{item.grants.map(role => t("role_" + role)).join(" · ")}</p></details>)}
          {!teams.length && <p className="org-members-empty">{t("no_teams")}</p>}
        </section>
        <section className="org-members-side-block"><header className="org-members-side-heading"><h2>{t("permissions_summary")}</h2>{settingsHref ? <a href={settingsHref}>{t("view_rules")}　›</a> : null}</header>
          <div className="org-summary-row"><span>{t("organization_repository")}</span><span>{repositoryCount}</span></div><div className="org-summary-row"><span>{t("default_role_label")}</span><span className="text-primary">{t("role_" + defaultRoleName)}</span></div><div className="org-summary-row"><span>{t("protected_branch")}</span><span>main</span></div><div className="org-summary-row"><span>{t("recent_change")}</span><span>{t("last_synced")}</span></div>
        </section>
      </aside>
    </section>
    <p className="org-members-notice"><ShieldAlert size={15} aria-hidden /><span>{t("security_notice")}</span></p>
  </div>;
}
