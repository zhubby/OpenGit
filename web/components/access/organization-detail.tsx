/**
 * [INPUT]: 真实组织成员、默认角色、团队继承及当前管理权限。
 * [OUTPUT]: 组织设置中的双语成员目录、团队侧栏和所有者的成员、团队、继承及默认权限操作。
 * [POS]: 组织权限完整交互，失权时拒绝写入并保留表单草稿。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import { useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { roleNames } from "@/lib/directory";
import type { OrgDetail } from "@/lib/access/contracts";
import { Field, Roles, SaveButton, ConfirmRemoval, fieldClass, useAccessMutation } from "./forms";
function MemberForm({ org, teamMode = false }: { org: string; teamMode?: boolean }) {
  const t = useTranslations("directory"); const mutation = useAccessMutation();
  const [login, setLogin] = useState(""); const [team, setTeam] = useState(""); const [role, setRole] = useState("member");
  function submit(event: FormEvent) { event.preventDefault(); void mutation.mutate(`/api/orgs/${encodeURIComponent(org)}/${teamMode ? "teams" : "members"}`, "PATCH", { login, role, ...(teamMode ? { team } : {}) }); }
  return <form className="panel grid min-w-0 gap-4 p-5" aria-label={t(teamMode ? "manage_team_members" : "manage_members")} onSubmit={submit}>
    <h2 className="section-label">{t(teamMode ? "manage_team_members" : "manage_members")}</h2><Field label={t("login")}><input required maxLength={80} className={fieldClass} value={login} onChange={event => setLogin(event.target.value)} /></Field>
    {teamMode && <Field label={t("team_name")}><input required maxLength={80} className={fieldClass} value={team} onChange={event => setTeam(event.target.value)} /></Field>}
    <Field label={t("role")}><select className={fieldClass} value={role} onChange={event => setRole(event.target.value)}><option value="member">{t("role_member")}</option>{!teamMode && <option value="owner">{t("role_owner")}</option>}<option value="remove">{t("remove_member")}</option></select></Field><ConfirmRemoval key={role} required={role === "remove"} />{mutation.feedback}<SaveButton pending={mutation.pending} />
  </form>;
}
function InheritanceForm({ org }: { org: string }) {
  const t = useTranslations("directory"); const mutation = useAccessMutation(); const [parent, setParent] = useState(""); const [child, setChild] = useState(""); const [remove, setRemove] = useState(false);
  return <form className="panel grid min-w-0 gap-4 p-5" aria-label={t("manage_inheritance")} onSubmit={event => { event.preventDefault(); void mutation.mutate(`/api/orgs/${encodeURIComponent(org)}/teams`, "PUT", { parent, child, remove }); }}><h2 className="section-label">{t("manage_inheritance")}</h2><p className="text-xs leading-5 text-muted-foreground">{t("inheritance_help")}</p><Field label={t("parent_team")}><input required className={fieldClass} value={parent} onChange={event => setParent(event.target.value)} /></Field><Field label={t("child_team")}><input required className={fieldClass} value={child} onChange={event => setChild(event.target.value)} /></Field><label className="flex gap-2 text-xs"><input type="checkbox" checked={remove} onChange={event => setRemove(event.target.checked)} />{t("remove_inheritance")}</label><ConfirmRemoval key={String(remove)} required={remove} />{mutation.feedback}<SaveButton pending={mutation.pending} /></form>;
}
function DefaultForm({ org, initialRole }: { org: string; initialRole: string }) {
  const t = useTranslations("directory"); const mutation = useAccessMutation(); const [role, setRole] = useState(initialRole);
  return <form className="panel grid gap-4 p-5" aria-label={t("manage_default_role")} onSubmit={event => { event.preventDefault(); void mutation.mutate(`/api/orgs/${encodeURIComponent(org)}/policy`, "PATCH", { role }); }}><h2 className="section-label">{t("manage_default_role")}</h2><p className="text-xs leading-5 text-muted-foreground">{t("default_role_help")}</p><Field label={t("role")}><Roles value={role} onChange={setRole} /></Field>{mutation.feedback}<SaveButton pending={mutation.pending} /></form>;
}

export function LiveOrganization({ detail }: { detail: OrgDetail }) {
  const t = useTranslations("directory");
  const [query, setQuery] = useState("");
  const org = detail.organization.name;
  const members = detail.members.filter(member => !member.team && member.login.includes(query.trim().toLowerCase()));
  const teamNames = [...new Set([
    ...detail.members.map(member => member.team),
    ...detail.parents.flatMap(edge => [edge.parent, edge.child]),
  ].filter(Boolean))].sort();

  return <div className="org-members-content">
    <section className="org-members-grid">
      <section className="panel org-members-main" aria-label={t("organization_members")}>
        <header className="org-members-panel-heading">
          <h2 className="section-label">{t("organization_members")} <span className="org-members-count">{members.length}</span></h2>
          <span className="org-members-panel-meta">{t("default_role_label")} · {t("role_" + (roleNames[Number(detail.role)] ?? "none"))}</span>
        </header>
        <div className="org-members-toolbar">
          <label className="org-members-search">
            <span className="sr-only">{t("filter_members")}</span>
            <input value={query} onChange={event => setQuery(event.target.value)} placeholder={t("filter_login_name_or_team")} />
          </label>
        </div>
        {members.map(member => {
          const teams = detail.members.filter(row => row.login === member.login && row.team);
          return <article key={member.login} className="org-member-row">
            <div className="org-member-person">
              <div className="org-member-person-fallback" aria-hidden>{member.login.slice(0, 2).toUpperCase()}</div>
              <div><h3>{member.login}</h3><p>@{member.login}</p></div>
            </div>
            <div className="org-member-role"><span>{t("role_" + member.role)}</span></div>
            <div className="org-member-teams">
              {teams.length ? teams.map(row => <span key={row.team}>{row.team}</span>) : <span className="is-empty">{t("no_team")}</span>}
            </div>
            <span className="org-member-status"><i aria-hidden></i>{t("status_active")}</span>
          </article>;
        })}
        {!members.length && <p role="status" className="org-members-empty">{t("no_members_match_this_filter")}</p>}
      </section>
      <section className="panel org-members-side" aria-label={t("organization_teams")}>
        <div className="org-members-side-block">
          <header className="org-members-side-heading"><h2>{t("teams_and_inheritance")}</h2><span>{teamNames.length}</span></header>
          {teamNames.map(team => {
            const logins = detail.members.filter(member => member.team === team).map(member => member.login);
            const parents = detail.parents.filter(edge => edge.child === team).map(edge => edge.parent);
            return <article key={team} className="org-team">
              <div className="teamtop"><strong>{team}</strong><small>{t("member_count", { count: logins.length })}</small></div>
              <p>{t("members")} · {logins.join(" · ") || t("none")}</p>
              <p className="org-team-grants">{t("inherits_from")} · {parents.join(" · ") || t("none")}</p>
            </article>;
          })}
          {!teamNames.length && <p className="org-members-empty">{t("no_teams")}</p>}
        </div>
      </section>
    </section>
    {detail.canManage ? <div className="org-members-forms">
      <MemberForm org={org} />
      <MemberForm org={org} teamMode />
      <InheritanceForm org={org} />
      <DefaultForm key={detail.role} org={org} initialRole={detail.role} />
    </div> : <p className="text-sm text-muted-foreground">{t("organization_owner_required")}</p>}
  </div>;
}
