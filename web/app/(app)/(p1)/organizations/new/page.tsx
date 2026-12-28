/**
 * [INPUT]: 当前数据源和登录会话。
 * [OUTPUT]: 位于 /organizations/new 的创建表单与返回组织目录的入口。
 * [POS]: 顶栏和组织目录的创建入口共同落点。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { ArrowLeft, Building2 } from "lucide-react";
import { OrganizationForm } from "@/components/access/organizations";
import { webDataMode } from "@/lib/opengit/data-source";

export async function generateMetadata() {
  const t = await getTranslations("directory");
  return { title: t("create_organization") };
}

export default async function NewOrganizationPage() {
  const t = await getTranslations("directory");
  const readOnly = webDataMode() !== "remote";
  return <div className="w-full">
    <Link href="/organizations" className="terminal-link inline-flex items-center gap-2"><ArrowLeft size={14} aria-hidden />{t("all_organizations")}</Link>
    <div className="mt-6 grid items-start gap-8 lg:grid-cols-[minmax(15rem,.78fr)_minmax(0,1.22fr)] lg:gap-12">
      <div className="min-w-0 lg:pt-5">
        <div className="section-label text-primary">{t("create_organization_kicker")}</div>
        <h1 className="mt-3 font-pixel text-4xl font-semibold leading-tight sm:text-5xl">{t("create_organization")}</h1>
        <p className="mt-4 max-w-md text-sm leading-7 text-muted-foreground">{t("create_organization_description")}</p>
        <div className="mt-8 border-y border-border py-5">
          <div className="flex items-center gap-2 text-sm font-semibold"><Building2 aria-hidden="true" className="size-4 text-primary" />{t("organization_overview")}</div>
          <p className="mt-2 text-xs leading-6 text-muted-foreground">{t("organization_overview_note")}</p>
        </div>
      </div>
      <OrganizationForm readOnly={readOnly} />
    </div>
  </div>;
}
