/**
 * [INPUT]: 当前账号可见的组织摘要。
 * [OUTPUT]: 首页“我的组织”卡片与组织概览短链接。
 * [POS]: 个人主页右栏，位于我的仓库和个人活动统计之间。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import { ownerHref } from "@/lib/resource-routes";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { ArrowRight, Building2 } from "lucide-react";
import { Avatar } from "@/components/pixels";
import type { HomeOrganization } from "@/lib/opengit/data-source";

export function HomeOrganizations({ organizations }: { organizations: HomeOrganization[] }) {
  const t = useTranslations("home");
  return <section className="panel overflow-hidden" aria-label={t("my_organizations")}>
    <div className="panel-heading">
      <h2 className="section-label"><Building2 size={16} aria-hidden />{t("my_organizations")}</h2>
      <Link href="/organizations" className="terminal-link flex items-center gap-1">{t("view_all")} <ArrowRight size={14} aria-hidden /></Link>
    </div>
    {organizations.length ? <div className="divide-y divide-border">
      {organizations.map(organization => <Link key={organization.name} href={ownerHref(organization.name)} className="group flex min-w-0 items-start gap-3 px-4 py-3.5 hover:bg-muted sm:px-5">
        <span className="grid size-9 shrink-0 place-items-center border border-primary/45 bg-background text-primary group-hover:border-primary" aria-hidden>
          {organization.avatarSeed ? <Avatar name={organization.name} seed={organization.avatarSeed} resolve={false} /> : <Building2 size={17} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block break-all text-[13px] font-semibold group-hover:text-primary">{organization.name}</span>
          <span className="mt-1 block break-words text-xs leading-5 text-muted-foreground">{organization.description || t("no_organization_description")}</span>
        </span>
        <ArrowRight size={14} className="mt-1 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-1 group-hover:text-primary" aria-hidden />
      </Link>)}
    </div> : <p role="status" className="p-5 text-sm text-muted-foreground">{t("no_organizations")}</p>}
  </section>;
}
