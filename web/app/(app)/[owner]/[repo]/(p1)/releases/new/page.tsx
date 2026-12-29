/**
 * [INPUT]: 仓库短路径、当前账号角色、分支及尚未创建发布的 Git 标签。
 * [OUTPUT]: 独立的新建发布页、双语富文本表单或空仓提示。
 * [POS]: 仅真实、未归档仓库的维护者和管理员可访问。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ReleaseEditor } from "@/components/releases/release-editor";
import { readRepository, webDataMode } from "@/lib/opengit/data-source";
import { readReleaseTargets } from "@/lib/releases-live/read";
import { canMaintainRepository } from "@/lib/repository-settings";
import { repositoryHref } from "@/lib/resource-routes";
import { repositoryParams } from "../../../route-params";

export async function generateMetadata() {
  return { title: (await getTranslations("releases"))("create_release") };
}

export default async function NewReleasePage({ params }: { params: Promise<{ owner: string; repo: string }> }) {
  const { owner, repo } = await repositoryParams(params);
  if (webDataMode() !== "remote") notFound();
  const repository = await readRepository(owner, repo);
  if (!repository || repository.archived || !canMaintainRepository(repository.role)) notFound();
  const [t, data] = await Promise.all([
    getTranslations("releases"), readReleaseTargets(owner, repo, repository.branch, true),
  ]);
  return <>
    <Link href={repositoryHref(owner, repo) + "/releases"} className="terminal-link">{t("all_releases")}</Link>
    <h1 className="my-5 text-2xl font-semibold">{t("create_release")}</h1>
    <section className="panel">
      {data.targets.length
        ? <ReleaseEditor repo={`${owner}/${repo}`} {...data} />
        : <p className="p-5 text-sm text-muted-foreground">{t("no_targets")}</p>}
    </section>
  </>;
}
