/**
 * [INPUT]: 当前账号可见的组织列表投影。
 * [OUTPUT]: 带像素建筑图标的双语组织目录和防重复提交的创建表单，已有组织与新建成功的组织均进入概览。
 * [POS]: 组织目录与创建表单，成员管理从组织设置进入。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import { ownerHref } from "@/lib/resource-routes";
import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ArrowUpRight, Building2, FolderGit2, UsersRound } from "lucide-react";
import { OrganizationIcon } from "@/components/organization-icon";
import type { Organization } from "@/lib/access/contracts";
import { Field, SaveButton, fieldClass, useAccessMutation } from "./forms";

export type OrganizationListItem = {
  name: string;
  description: string;
  avatarSeed?: string;
  memberCount?: number;
  repositoryCount?: number;
  updated?: string;
  role?: string;
};

export function OrganizationForm({ readOnly = false }: { readOnly?: boolean }) {
  const t = useTranslations("directory");
  const router = useRouter();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const mutation = useAccessMutation();
  function submit(event: FormEvent) {
    event.preventDefault();
    void mutation.mutate("/api/orgs", "POST", { name, description }, data => {
      const organization = data.organization as Organization | undefined;
      if (organization) router.push(ownerHref(organization.name));
    });
  }
  return <form className="panel min-w-0 overflow-hidden" aria-label={t("create_organization")} onSubmit={readOnly ? undefined : submit}>
    <header className="border-b border-border bg-[#14201b] px-5 py-4 sm:px-6">
      <div className="section-label"><Building2 aria-hidden="true" />{t("organization_details")}</div>
      <p className="mt-2 text-xs leading-5 text-muted-foreground">{t("create_organization_note")}</p>
    </header>
    <fieldset disabled={readOnly || mutation.pending} className="grid min-w-0 gap-5 p-5 sm:p-6">
      <Field label={t("organization_name")}><input required pattern="[a-z0-9][a-z0-9._-]{0,79}" maxLength={80} autoCapitalize="none" className={`${fieldClass} py-3`} value={name} onChange={event => setName(event.target.value)} /><span className="mt-1 block text-[11px] leading-5">{t("organization_name_hint")}</span></Field>
      <Field label={t("description")}><textarea rows={4} maxLength={4096} className={`${fieldClass} py-3`} value={description} onChange={event => setDescription(event.target.value)} /></Field>
      {mutation.feedback}
    </fieldset>
    <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-[#14201b] px-5 py-4 sm:px-6">
      {readOnly ? <p className="text-xs text-muted-foreground">{t("full_session_read_only_demo")}</p> : <span className="text-xs text-muted-foreground">{t("organization_owner_required")}</span>}
      <SaveButton pending={mutation.pending} disabled={readOnly || mutation.blocked}>{t("create_organization")}</SaveButton>
    </footer>
  </form>;
}

export function OrganizationDirectory({ organizations }: { organizations: OrganizationListItem[] }) {
  const t = useTranslations("directory");
  return <section className="panel overflow-hidden" aria-label={t("organization_directory")}>
    <header className="panel-heading items-end">
      <div>
        <h2 className="section-label"><Building2 aria-hidden />{t("visible_organizations")}</h2>
        <p className="mt-1 text-xs text-muted-foreground">{t("directory_list_description")}</p>
      </div>
      <span className="font-mono text-xs text-primary">{String(organizations.length).padStart(2, "0")} {t("organization_count_suffix")}</span>
    </header>
    {organizations.length ? <div className="divide-y divide-border">
      {organizations.map((organization, index) => <Link key={organization.name} href={ownerHref(organization.name)} className="group grid gap-4 px-4 py-5 transition-colors hover:bg-muted sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-center sm:px-5">
        <span className="relative grid size-12 shrink-0 place-items-center border border-primary/45 bg-background text-primary transition-colors group-hover:border-primary" aria-hidden>
          <span className="[&_svg]:size-9"><OrganizationIcon name={organization.name} seed={organization.avatarSeed} /></span>
          <span className="absolute -bottom-px -right-px bg-primary px-1 font-mono text-[9px] leading-4 text-primary-foreground">{String(index + 1).padStart(2, "0")}</span>
        </span>
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1"><span className="break-all text-lg font-semibold text-foreground group-hover:text-primary">{organization.name}</span><span className="border border-primary/40 px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-primary">{organization.role ?? t("organization_member")}</span></span>
          <span className="mt-1 block whitespace-pre-wrap break-words text-sm leading-6 text-muted-foreground">{organization.description || t("no_organization_description")}</span>
          <span className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {organization.memberCount !== undefined && <span className="inline-flex items-center gap-1.5"><UsersRound size={13} aria-hidden />{t("member_count", { count: organization.memberCount })}</span>}
            {organization.repositoryCount !== undefined && <span className="inline-flex items-center gap-1.5"><FolderGit2 size={13} aria-hidden />{t("repository_count", { count: organization.repositoryCount })}</span>}
            {organization.updated && <span>{t("updated")} {organization.updated}</span>}
          </span>
        </span>
        <span className="inline-flex items-center gap-2 text-xs text-primary sm:justify-self-end">{t("open_organization")} <ArrowUpRight size={15} aria-hidden /></span>
      </Link>)}
    </div> : <div className="px-5 py-12 text-center"><Building2 className="mx-auto size-8 text-muted-foreground" aria-hidden /><p className="mt-3 text-sm text-muted-foreground">{t("no_organizations")}</p></div>}
  </section>;
}
