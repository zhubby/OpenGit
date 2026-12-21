/**
 * [INPUT]: 有效真实 Web 会话与运行时数据源。
 * [OUTPUT]: 本人或有权限组织的仓库创建表单和迁入入口。
 * [POS]: 建仓页面，演示模式保持只读。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { currentSession } from "@/lib/auth/session";
import { webDataMode } from "@/lib/opengit/data-source";
import { RepositoryForm } from "@/components/repository-form";
export default async function NewRepositoryPage() {
  const t = await getTranslations("repository");
  if (webDataMode() !== "remote") notFound();
  const session = await currentSession(); if (!session) notFound();
  return <><h1 className="mb-5 text-xl font-semibold">{t("create_repository")}</h1><Link href="/repos/import" className="terminal-link mb-5 inline-block">{(await getTranslations("imports"))("title")}</Link><RepositoryForm login={session.login} /></>;
}
