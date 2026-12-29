/**
 * [INPUT]: 组织名称、直接成员、默认仓库角色及当前用户的管理权限。
 * [OUTPUT]: 按用户名或显示名筛选的成员列表，以及所有者的添加、编辑和默认角色入口。
 * [POS]: 组织设置的共用成员页，演示数据和普通成员只读。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
"use client";

import { Pencil, Search, Settings2, UserPlus, UsersRound } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { MemberDialog, type MemberAction } from "@/components/access/organization-detail";
import { DisplayTime } from "@/components/localized-data";
import { Avatar } from "@/components/pixels";
import { Button } from "@/components/ui/button";
import { roleNames, type OrgMember } from "@/lib/directory";

type Person = { login: string; role: string } & Partial<Pick<OrgMember, "display" | "status" | "lastActive">>;

export function MemberDirectory({ org, members, defaultRole, canManage = false }: {
  org: string;
  members: Person[];
  defaultRole: number;
  canManage?: boolean;
}) {
  const t = useTranslations("directory");
  const [query, setQuery] = useState("");
  const [action, setAction] = useState<MemberAction | null>(null);
  const search = query.trim().replace(/^@/, "").toLowerCase();
  const filtered = members.filter(member =>
    member.login.toLowerCase().includes(search) || member.display?.toLowerCase().includes(search));
  const roleLabel = t("role_" + (roleNames[defaultRole] ?? "none"));

  return <section className="panel org-members-main" aria-label={t("organization_members")}>
    <header className="panel-heading">
      <h2 className="section-label"><UsersRound aria-hidden />{t("organization_members")}
        <span className="org-members-count">{filtered.length}/{members.length}</span>
      </h2>
      {canManage ? <Button size="sm" aria-haspopup="dialog" onClick={() => setAction({ kind: "add" })}>
        <UserPlus aria-hidden />{t("add_member")}
      </Button> : <span className="text-xs text-muted-foreground">{t("read_only")}</span>}
    </header>
    <div className="org-members-toolbar">
      <label className="org-members-search">
        <Search size={15} aria-hidden />
        <span className="sr-only">{t("filter_members")}</span>
        <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={t("filter_login_name")} />
      </label>
      {canManage ? <Button variant="outline" size="sm" aria-label={t("manage_default_role")} aria-haspopup="dialog"
        className="h-auto min-h-9 max-w-full flex-wrap whitespace-normal py-2"
        onClick={() => setAction({ kind: "default", role: String(defaultRole) })}>
        <Settings2 aria-hidden />{t("manage_default_role")}<span className="text-primary">{roleLabel}</span>
      </Button> : <span className="text-xs text-muted-foreground">{t("manage_default_role")} · {roleLabel}</span>}
    </div>
    {filtered.map(member => <article key={member.login} className="org-member-row">
      <div className="org-member-person">
        <Avatar name={member.login} />
        <div className="min-w-0">
          <h3>{member.display || "@" + member.login}</h3>
          {member.display && <p>@{member.login}{member.lastActive && <> · <DisplayTime value={member.lastActive} /></>}</p>}
        </div>
      </div>
      <div className="org-member-meta">
        <span className={member.role === "owner" ? "org-member-role is-owner" : "org-member-role"}>{t("role_" + member.role)}</span>
        {member.status && <span className={member.status === "invited" ? "org-member-status is-invited" : "org-member-status"}>
          <i aria-hidden />{t("status_" + member.status)}
        </span>}
      </div>
      {canManage && <Button variant="ghost" size="icon" aria-haspopup="dialog" aria-label={t("edit_login", { login: member.login })}
        onClick={() => setAction({ kind: "edit", login: member.login, role: member.role })}>
        <Pencil aria-hidden />
      </Button>}
    </article>)}
    {!filtered.length && <p role="status" className="p-5 text-sm text-muted-foreground">{t("no_members_match_this_filter")}</p>}
    {canManage && action && <MemberDialog org={org} action={action} onClose={() => setAction(null)} />}
  </section>;
}
