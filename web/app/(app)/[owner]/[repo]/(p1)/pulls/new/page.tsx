/**
 * [INPUT]: 目标仓库短路径、当前会话可见仓库和目标仓库的分支。
 * [OUTPUT]: 独立的新建 MR 页，源仓库仅包含当前账号可写的本仓或直接 Fork。
 * [POS]: 真实 MR 新建入口，演示、已归档和没有可写来源的仓库不展示写入表单。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { NewMergeForm } from "@/components/reviews/new-merge-form";
import { readRemoteRefs, readRepositories, webDataMode } from "@/lib/opengit/data-source";
import { repositoryPath } from "@/lib/resource-routes";
import { mergeSources } from "@/lib/reviews-live/sources";
import { repositoryParams } from "../../../route-params";

export async function generateMetadata() {
  return { title: (await getTranslations("reviews"))("new_mr") };
}

export default async function NewMergePage({ params }: { params: Promise<{ owner: string; repo: string }> }) {
  const { owner, repo } = await repositoryParams(params);
  if (webDataMode() !== "remote") notFound();
  const repositories = await readRepositories();
  const target = repositories.find(item => item.owner === owner && item.name === repo);
  if (!target) notFound();
  const sources = mergeSources(target, repositories);
  if (!sources.length) notFound();
  const path = `${owner}/${repo}`;
  const [t, branches] = await Promise.all([getTranslations("reviews"), readRemoteRefs(owner, repo)]);
  return <>
    <Link href={repositoryPath(path) + "/pulls"} className="terminal-link">{t("all_merge_requests")}</Link>
    <h1 className="my-5 text-2xl font-semibold">{t("new_mr")}</h1>
    <section className="panel">
      {branches.length
        ? <NewMergeForm key={path} repo={path} sources={sources} branches={branches} defaultBranch={target.branch} />
        : <p className="p-5 text-sm text-muted-foreground">{t("no_target_branches")}</p>}
    </section>
  </>;
}
