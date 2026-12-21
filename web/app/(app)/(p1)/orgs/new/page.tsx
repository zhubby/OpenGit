/**
 * [INPUT]: 当前数据源和登录会话。
 * [OUTPUT]: 独立的组织创建表单。
 * [POS]: 顶部新增菜单的组织创建入口。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { SectionTitle } from "@/components/terminal";
import { OrganizationForm } from "@/components/access/organizations";
import { webDataMode } from "@/lib/opengit/data-source";

export async function generateMetadata() {
  const t = await getTranslations("directory");
  return { title: t("create_organization") };
}

export default async function NewOrganizationPage() {
  const t = await getTranslations("directory");
  const readOnly = webDataMode() !== "remote";
  return <>
    <Link href="/orgs" className="terminal-link inline-flex items-center gap-2"><ArrowLeft size={14} aria-hidden />{t("all_organizations")}</Link>
    <SectionTitle kicker={t("live_directory")} title={t("create_organization")} detail={t("directory_description")} />
    <div className="max-w-2xl"><OrganizationForm readOnly={readOnly} /></div>
  </>;
}
