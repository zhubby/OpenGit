/**
 * [INPUT]: 有效真实 Web 会话与运行时数据源。
 * [OUTPUT]: 本人或有权限组织的仓库创建表单和迁入入口。
 * [POS]: 建仓页面，演示模式保持只读。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { GitFork } from "lucide-react";
import { notFound } from "next/navigation";
import { currentSession } from "@/lib/auth/session";
import { webDataMode } from "@/lib/opengit/data-source";
import { RepositoryForm } from "@/components/repository-form";
import { Button } from "@/components/ui/button";

export async function generateMetadata() {
  const t = await getTranslations("repository");
  return { title: t("create_repository") };
}

export default async function NewRepositoryPage() {
  const t = await getTranslations("repository");
  const imports = await getTranslations("imports");
  if (webDataMode() !== "remote") notFound();
  const session = await currentSession(); if (!session) notFound();
  return <div className="mx-auto max-w-5xl">
    <Link href="/repos" className="terminal-link inline-flex items-center gap-2">{t("all_repositories")}</Link>
    <div className="mt-6 grid items-start gap-8 lg:grid-cols-[minmax(15rem,.78fr)_minmax(0,1.22fr)] lg:gap-12">
      <div className="min-w-0 lg:pt-5">
        <div className="section-label text-primary">{t("create_repository_kicker")}</div>
        <h1 className="mt-3 font-pixel text-4xl font-semibold leading-tight sm:text-5xl">{t("create_repository")}</h1>
        <p className="mt-4 max-w-md text-sm leading-7 text-muted-foreground">{t("create_repository_description")}</p>
        <section className="mt-8 border-y border-border py-5" aria-labelledby="repository-import-heading">
          <div className="flex items-center gap-2 text-sm font-semibold" id="repository-import-heading"><GitFork aria-hidden="true" className="size-4 text-primary" />{imports("title")}</div>
          <p className="mt-2 text-xs leading-6 text-muted-foreground">{imports("intro")}</p>
          <Button asChild variant="outline" size="sm" className="mt-4"><Link href="/repos/import">{imports("title")}</Link></Button>
        </section>
      </div>
      <RepositoryForm login={session.login} />
    </div>
  </div>;
}
