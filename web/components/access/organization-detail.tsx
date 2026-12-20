/**
 * [INPUT]: 真实组织成员、默认角色、团队继承及当前管理权限。
 * [OUTPUT]: 双语成员目录和所有者的成员、团队、继承及默认权限操作。
 * [POS]: 组织权限完整交互，失权时拒绝写入并保留表单草稿。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import { useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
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
  const t = useTranslations("directory"); const [query, setQuery] = useState("");
  const members = detail.members.filter(member => !member.team && member.login.includes(query.trim().toLowerCase()));
  const teamNames = [...new Set([...detail.members.map(member => member.team), ...detail.parents.flatMap(edge => [edge.parent, edge.child])])].filter(Boolean).sort();
  return <div className="grid gap-5"><section className="panel" aria-label={t("organization_members")}><header className="panel-heading"><h2 className="section-label">{t("members")}</h2><span className="text-xs text-primary">{t("default_role_badge", { role: t("role_" + ["none", "read", "triage", "write", "maintain", "admin"][Number(detail.role)]) })}</span></header><div className="p-4"><Field label={t("filter_members")}><input className={fieldClass} value={query} onChange={event => setQuery(event.target.value)} /></Field></div>{members.map(member => <article key={member.login} className="flex flex-wrap justify-between gap-3 border-t border-border p-4 text-sm"><p className="break-all font-semibold">{member.login}</p><p>{t("role_" + member.role)}</p><p className="w-full text-xs text-muted-foreground">{t("teams")} · {detail.members.filter(row => row.login === member.login && row.team).map(row => row.team).join(" · ") || t("no_team")}</p></article>)}{!members.length && <p className="p-5 text-sm text-muted-foreground">{t("no_members_match_this_filter")}</p>}</section>
    <section className="panel" aria-label={t("organization_teams")}><h2 className="panel-heading section-label">{t("teams")}</h2>{teamNames.map(team => <article key={team} className="border-t border-border p-4"><h3 className="break-all text-sm font-semibold">{team}</h3><p className="mt-2 text-xs text-muted-foreground">{t("members")} · {detail.members.filter(member => member.team === team).map(member => member.login).join(" · ") || t("none")}</p><p className="mt-2 text-xs text-primary">{t("inherits_from")} · {detail.parents.filter(edge => edge.child === team).map(edge => edge.parent).join(" · ") || t("none")}</p></article>)}{!teamNames.length && <p className="p-5 text-sm text-muted-foreground">{t("no_teams")}</p>}</section>
    {detail.canManage ? <div className="grid items-start gap-5 md:grid-cols-2"><MemberForm org={detail.organization.name} /><MemberForm org={detail.organization.name} teamMode /><InheritanceForm org={detail.organization.name} /><DefaultForm key={detail.role} org={detail.organization.name} initialRole={detail.role} /></div> : <p className="text-sm text-muted-foreground">{t("organization_owner_required")}</p>}
  </div>;
}
