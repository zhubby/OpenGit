/**
 * [INPUT]: 组织团队成员、继承关系、默认角色、写入权限与当前语言。
 * [OUTPUT]: 双语团队成员和继承关系管理表单、默认角色及操作反馈。
 * [POS]: 组织设置 teams 分区，成员与角色写入保留协议值。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { browserWrite } from "@/lib/api/browser-write";
import type { Member, Parent } from "@/lib/access/contracts";

const field = "min-h-11 min-w-0 border border-border bg-background px-3 text-sm";
const button = "min-h-11 border border-primary px-4 text-xs text-primary";
const roleKeys = ["role_none", "role_read", "role_triage", "role_write", "role_maintain", "role_admin"] as const;

export function TeamDirectory({ org, canManage, members, parents, defaultRole }: {
  org: string; canManage: boolean; members: Member[]; parents: Parent[]; defaultRole: number;
}) {
  const t = useTranslations("directory");
  const path = `/api/orgs/${encodeURIComponent(org)}`;
  const initialTeams = useMemo(() => Array.from(new Set(members.map(member => member.team).filter(Boolean))), [members]);
  const [team, setTeam] = useState(initialTeams[0] ?? "");
  const [login, setLogin] = useState("");
  const [parent, setParent] = useState("");
  const [child, setChild] = useState(initialTeams[0] ?? "");
  const [role, setRole] = useState("member");
  const [message, setMessage] = useState("");
  const [teams, setTeams] = useState(initialTeams);

  async function saveMember(event: React.FormEvent) {
    event.preventDefault();
    if (!team || !login) return;
    try {
      await browserWrite(`${path}/teams`, "PATCH", { team, login, role });
      if (role === "member") setTeams(rows => rows.includes(team) ? rows : [...rows, team]);
      setMessage(t(role === "remove" ? "team_member_removed" : "team_member_saved", { login, team }));
    } catch { setMessage(t("team_member_failed")); }
  }

  async function setParentRelation(parent: string, child: string, remove: boolean) {
    if (!parent || !child || parent === child) return;
    try {
      await browserWrite(`${path}/teams`, "PUT", { parent, child, remove });
      setMessage(remove ? t("team_inheritance_removed") : t("team_inheritance_saved", { parent, child }));
    } catch { setMessage(t(remove ? "team_inheritance_remove_failed" : "team_inheritance_failed")); }
  }

  async function setDefault(event: React.ChangeEvent<HTMLSelectElement>) {
    try {
      await browserWrite(`${path}/policy`, "PATCH", { role: event.target.value });
      setMessage(t("team_default_saved"));
    } catch { setMessage(t("team_default_failed")); }
  }

  return <div className="min-w-0 space-y-5">
    <section className="panel p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{t("teams")}</h2>
        <span className="text-xs text-muted-foreground">{t("team_count", { count: teams.length })}</span>
      </div>
      <div className="mt-4 grid gap-2 sm:grid-cols-2">
        {teams.map(item => <button key={item} type="button" onClick={() => { setTeam(item); setChild(item); }}
          className={`min-h-11 break-all border px-3 text-left text-sm ${team === item ? "border-primary text-primary" : "border-border"}`}>
          {item}<span className="mt-1 block text-xs text-muted-foreground">
            {t("team_members_count", { count: members.filter(member => member.team === item).length })}
          </span>
        </button>)}
        {!teams.length && <p className="text-sm text-muted-foreground">{t("team_none")} {canManage && t("team_none_create")}</p>}
      </div>
      <form onSubmit={saveMember} aria-label={t("team_save_member")} className="mt-5 grid gap-2 lg:grid-cols-[1fr_1fr_10rem_auto]">
        <input value={team} onChange={event => setTeam(event.target.value)}
          aria-label={t("team_name")} placeholder={t("team_name")} className={field} disabled={!canManage} />
        <input value={login} onChange={event => setLogin(event.target.value)}
          aria-label={t("login")} placeholder={t("login")} className={field} disabled={!canManage} />
        <select aria-label={t("role")} value={role} onChange={event => setRole(event.target.value)} className={field} disabled={!canManage}>
          <option value="member">{t("member_role")}</option>
          <option value="remove">{t("team_remove")}</option>
        </select>
        <button disabled={!canManage} className={button} type="submit">{t("team_save_member")}</button>
      </form>
    </section>
    <section className="panel p-5">
      <h2 className="text-lg font-semibold">{t("team_inheritance")}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{t("team_inheritance_help")}</p>
      <div className="mt-4 space-y-2">{parents.map(item =>
        <div key={`${item.parent}:${item.child}`} className="flex flex-wrap items-center justify-between gap-2 break-all border border-border p-3 text-sm">
          <span>{item.parent} → {item.child}</span>
          <button type="button" disabled={!canManage} onClick={() => void setParentRelation(item.parent, item.child, true)}
            className="text-xs text-destructive">{t("team_remove")}</button>
        </div>)}</div>
      <form onSubmit={event => { event.preventDefault(); void setParentRelation(parent, child, false); }}
        aria-label={t("team_inheritance_add")} className="mt-4 grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
        <input value={parent} onChange={event => setParent(event.target.value)}
          aria-label={t("team_parent")} placeholder={t("team_parent")} className={field} disabled={!canManage} />
        <input value={child} onChange={event => setChild(event.target.value)}
          aria-label={t("team_child")} placeholder={t("team_child")} className={field} disabled={!canManage} />
        <button disabled={!canManage} className={button} type="submit">{t("team_inheritance_add")}</button>
      </form>
    </section>
    <section className="panel p-5">
      <label className="grid gap-2 text-sm">
        <span className="font-semibold">{t("manage_default_role")}</span>
        <select defaultValue={String(defaultRole)} onChange={event => void setDefault(event)} disabled={!canManage} className={field}>
          {roleKeys.map((key, index) => <option key={key} value={index}>{t(key)}</option>)}
        </select>
      </label>
      {message && <p role="status" className="mt-3 break-words text-xs text-muted-foreground">{message}</p>}
    </section>
  </div>;
}
