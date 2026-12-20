/**
 * [INPUT]: 仓库 owner/name、协作者授权和分支引用规则样例。
 * [OUTPUT]: 当前语言的当前语言的有效角色来源、团队继承和分支保护只读面板。
 * [POS]: P1 仓库权限页面，未知资源返回 404。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { ArrowLeft, KeyRound } from "lucide-react";
import { notFound } from "next/navigation";
import { AccessDirectory } from "@/components/directory/access-directory";
import { getRepoAccess } from "@/lib/directory";
import { repos } from "@/lib/fixtures";

export async function generateMetadata({ params }: { params: Promise<{ owner: string; repo: string }> }) {
  const { owner, repo } = await params;
  const t = await getTranslations("directory");
  return { title: t("access_title", {name: `${owner}/${repo}`}) };
}

export default async function RepositoryAccessPage({ params }: { params: Promise<{ owner: string; repo: string }> }) {
  const t = await getTranslations("directory");
  const { owner, repo } = await params;
  const path = `${owner}/${repo}`;
  const repository = repos.find((item) => item.owner === owner && item.name === repo);
  const data = getRepoAccess(path);
  if (!repository || !data) notFound();
  return <>
    <Link href={`/repos/${path}`} className="terminal-link inline-flex items-center gap-2"><ArrowLeft size={14} aria-hidden />{t("back_to_repository")}</Link>
    <div className="my-5 flex flex-wrap items-end justify-between gap-4"><div><p className="mb-2 flex items-center gap-2 text-xs tracking-widest text-primary"><KeyRound size={15} aria-hidden />{path.toUpperCase()} / {t("access")}</p><h1 className="font-pixel text-4xl font-semibold sm:text-5xl">{t("access")}</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">{t("who_can_read_change_and_protect_this_repository_effective_roles_incl")}</p></div><span className="border border-[var(--amber)] px-2 py-1 text-xs text-[var(--amber)]">{t("read_only_demo")}</span></div>
    <AccessDirectory grants={data.grants} rules={data.rules} />
  </>;
}
