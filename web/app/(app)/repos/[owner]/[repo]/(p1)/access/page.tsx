/**
 * [INPUT]: 仓库 owner/name、当前会话与真实授权和引用保护规则。
 * [OUTPUT]: 双语有效权限来源、协作者及分支规则读写，演示独立保留。
 * [POS]: 仓库权限页面，无权及未知资源返回 404，远端无演示回退。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { ArrowLeft, KeyRound } from "lucide-react";
import { notFound } from "next/navigation";
import { LiveRepositoryAccess } from "@/components/access/repository-access";
import { webDataMode } from "@/lib/opengit/data-source";
import { accessPage } from "@/lib/access/server";
import { repositoryAccess } from "@/lib/access/data";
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
  if (webDataMode() === "remote") return <><Link href={`/repos/${path}`} className="terminal-link">{t("back_to_repository")}</Link><h1 className="my-5 break-all text-2xl font-semibold">{t("access_title", { name: path })}</h1><LiveRepositoryAccess data={await accessPage(token => repositoryAccess(token, path))} /></>;
  const repository = repos.find((item) => item.owner === owner && item.name === repo);
  const data = getRepoAccess(path);
  if (!repository || !data) notFound();
  return <>
    <Link href={`/repos/${path}`} className="terminal-link inline-flex items-center gap-2"><ArrowLeft size={14} aria-hidden />{t("back_to_repository")}</Link>
    <div className="my-5 flex flex-wrap items-end justify-between gap-4"><div><p className="mb-2 flex items-center gap-2 text-xs tracking-widest text-primary"><KeyRound size={15} aria-hidden />{path.toUpperCase()} / {t("access")}</p><h1 className="font-pixel text-4xl font-semibold sm:text-5xl">{t("access")}</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">{t("who_can_read_change_and_protect_this_repository_effective_roles_incl")}</p></div><span className="border border-[var(--amber)] px-2 py-1 text-xs text-[var(--amber)]">{t("read_only_demo")}</span></div>
    <AccessDirectory grants={data.grants} rules={data.rules} />
  </>;
}
