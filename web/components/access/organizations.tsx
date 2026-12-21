/**
 * [INPUT]: 当前账号可见的真实组织列表。
 * [OUTPUT]: 双语组织目录和创建交互，不伪造成员或仓库统计。
 * [POS]: 真实组织入口，创建成功后进入该组织成员管理。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import type { Organization } from "@/lib/access/contracts";
import { Field, SaveButton, fieldClass, useAccessMutation } from "./forms";
export function LiveOrganizations({ organizations }: { organizations: Organization[] }) {
  const t = useTranslations("directory");
  return <section className="panel" aria-label={t("organization_directory")}>
    <h2 className="panel-heading section-label">{t("visible_organizations")} · {organizations.length}</h2>
    {organizations.map(org => <Link key={org.name} href={`/orgs/${encodeURIComponent(org.name)}/members`} className="block border-t border-border p-5 hover:bg-muted"><p className="break-words text-sm font-semibold text-primary">{org.name}</p><p className="mt-2 whitespace-pre-wrap break-words text-sm text-muted-foreground">{org.description}</p></Link>)}
    {!organizations.length && <p className="p-5 text-sm text-muted-foreground">{t("no_organizations")}</p>}
  </section>;
}

export function OrganizationForm({ readOnly = false }: { readOnly?: boolean }) {
  const t = useTranslations("directory");
  const router = useRouter();
  const [name, setName] = useState(""); const [description, setDescription] = useState("");
  const mutation = useAccessMutation();
  function submit(event: FormEvent) {
    event.preventDefault();
    void mutation.mutate("/api/orgs", "POST", { name, description }, data => {
      const org = data.organization as Organization | undefined;
      if (org) router.push(`/orgs/${encodeURIComponent(org.name)}/members`);
    });
  }
  return <form className="panel grid min-w-0 gap-4 p-5" aria-label={t("create_organization")} onSubmit={readOnly ? undefined : submit}>
    <h2 className="section-label">{t("create_organization")}</h2>
    <fieldset disabled={readOnly} className="grid min-w-0 gap-4">
      <Field label={t("organization_name")}><input required pattern="[a-z0-9][a-z0-9._-]{0,79}" maxLength={80} autoCapitalize="none" className={fieldClass} value={name} onChange={event => setName(event.target.value)} /></Field>
      <Field label={t("description")}><textarea rows={3} maxLength={4096} className={fieldClass} value={description} onChange={event => setDescription(event.target.value)} /></Field>
      {mutation.feedback}
      <SaveButton pending={mutation.pending}>{t("create_organization")}</SaveButton>
    </fieldset>
    {readOnly && <p className="text-xs text-muted-foreground">{t("full_session_read_only_demo")}</p>}
  </form>;
}
