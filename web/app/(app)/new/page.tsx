/**
 * [INPUT]: 有效真实 Web 会话与运行时数据源。
 * [OUTPUT]: 本人或有权限组织的建仓表单和 /new/import 导入入口。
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
import { organizations, organization } from "@/lib/access/data";

export async function generateMetadata() {
  const t = await getTranslations("repository");
  return { title: t("create_repository") };
}

export default async function NewRepositoryPage() {
  const t = await getTranslations("repository");
  const imports = await getTranslations("imports");
  if (webDataMode() !== "remote") notFound();
  const session = await currentSession(); if (!session) notFound();
  const availableOwners: Array<{ name: string; kind: "user" | "organization"; description: string; avatarSeed?: string }> = [{ name: session.login, kind: "user", description: "" }];
  try {
    const visible = await organizations(session.token);
    const eligible = await Promise.all(visible.map(async item => {
      try { return (await organization(session.token, item.name)).canManage ? item : null; }
      catch { return null; }
    }));
    availableOwners.push(...eligible.filter((item): item is NonNullable<typeof item> => item !== null).map(item => ({ name: item.name, kind: "organization" as const, description: item.description, avatarSeed: item.avatarSeed })));
  } catch { /* 上游暂时不可用时仍允许创建个人仓库。 */ }
  return <div className="w-full">
    <Link href="/explore" className="terminal-link inline-flex items-center gap-2">{t("all_repositories")}</Link>
    <div className="mt-6 grid items-start gap-8 lg:grid-cols-[minmax(15rem,.78fr)_minmax(0,1.22fr)] lg:gap-12">
      <div className="min-w-0 lg:pt-5">
        <div className="section-label text-primary">{t("create_repository_kicker")}</div>
        <h1 className="mt-3 font-pixel text-4xl font-semibold leading-tight sm:text-5xl">{t("create_repository")}</h1>
        <p className="mt-4 max-w-md text-sm leading-7 text-muted-foreground">{t("create_repository_description")}</p>
        <section className="mt-8 border-y border-border py-5" aria-labelledby="import-repository-heading">
          <div className="flex items-center gap-2 text-sm font-semibold" id="import-repository-heading"><GitFork aria-hidden="true" className="size-4 text-primary" />{imports("title")}</div>
          <p className="mt-2 text-xs leading-6 text-muted-foreground">{imports("intro")}</p>
          <Button asChild variant="outline" size="sm" className="mt-4"><Link href="/new/import">{imports("title")}</Link></Button>
        </section>
      </div>
      <RepositoryForm login={session.login} owners={availableOwners} />
    </div>
  </div>;
}
