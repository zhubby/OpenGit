/**
 * [INPUT]: 仓库所有者、名称与配置的 Web 数据源。
 * [OUTPUT]: 当前语言的仓库总览、README、源码预览和活动。
 * [POS]: P0 仓库总览路由。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { ArrowRight, BookOpen, GitBranch } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActivityStream } from "@/components/app-shell";
import { CodeViewer } from "@/components/code-viewer";
import { Button } from "@/components/ui/button";
import { findTreeNode, getRepoTree, getTreeRoot, treeHref } from "@/lib/tree";
import { WebDataSourceError, readEvents, readRemoteRefs, readRemoteFile, readRemoteTree, readRepository, webDataMode } from "@/lib/opengit/data-source";
import { repos } from "@/lib/fixtures";

export async function generateMetadata({ params }: { params: Promise<{ owner: string; repo: string }> }) {
  const { owner, repo } = await params;
  return { title: (await getTranslations("repository"))("overview_title", {name: `${owner}/${repo}`}) };
}

export default async function RepoPage({ params }: { params: Promise<{ owner: string; repo: string }> }) {
  const t = await getTranslations("repository");
  const { owner, repo } = await params;
  const remote = webDataMode() === "remote";
  const repository = remote ? await readRepository(owner, repo) : repos.find((item) => item.owner === owner && item.name === repo);
  if (!repository) notFound();
  const revision = repository.branch;

  if (remote) {
    const refs = await readRemoteRefs(owner, repo);
    if (!refs.length) return <section className="panel p-5"><h2 className="text-lg font-semibold">{t("empty_repository")}</h2><p className="mt-3 text-sm text-muted-foreground">{t("empty_repository_hint")}</p><p className="mt-3 font-mono text-sm">{owner}/{repo} · {revision}</p></section>;
    try {
      const tree = await readRemoteTree(owner, repo, revision);
      const root = getTreeRoot(tree, revision);
      if (!root) notFound();
      const readme = Object.hasOwn(root.entries, "README.md") ? await readRemoteFile(owner, repo, revision, ["README.md"]) : undefined;
      const preview = readme;
      const activities = await readEvents(`${owner}/${repo}`);
      return <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]"><div className="min-w-0 space-y-6"><article className="panel"><header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] px-4 py-3 text-xs">{readme ? <Link href={treeHref(owner, repo, ["README.md"], revision)} className="flex items-center gap-2 hover:text-[var(--green)]"><BookOpen aria-hidden="true" className="size-4 text-[var(--green)]" /> README.md</Link> : <span>{t("overview")}</span>}<span className="flex items-center gap-2 text-[var(--muted)]"><GitBranch aria-hidden="true" className="size-4" /> {revision}</span></header><div className="space-y-4 p-5"><h2 className="text-xl font-semibold">{readme?.lines[0]?.replace(/^# /, "") ?? repo}</h2><p className="whitespace-pre-line text-sm leading-6 text-[var(--muted)]">{readme?.lines.slice(1).join("\n").trim() || repository.description}</p><Button asChild size="sm"><Link href={treeHref(owner, repo, [], revision)}>{t("browse_code")} <ArrowRight aria-hidden="true" /></Link></Button></div></article>{preview && <CodeViewer file={preview} path={["README.md"]} revision={revision} href={treeHref(owner, repo, ["README.md"], revision)} />}</div><ActivityStream repo={`${owner}/${repo}`} items={activities} history /></div>;
    } catch (error) { if (error instanceof WebDataSourceError && [401, 403, 404].includes(error.status)) notFound(); throw error; }
  }

  const tree = getRepoTree(owner, repo); if (!tree) notFound();
  const root = getTreeRoot(tree, revision); if (!root) notFound();
  const readme = findTreeNode(root, ["README.md"]); const preview = findTreeNode(root, tree.previewPath);
  return <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]"><div className="min-w-0 space-y-6"><article className="panel"><header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] px-4 py-3 text-xs">{readme?.kind === "file" ? <Link href={treeHref(owner, repo, ["README.md"], revision)} className="flex items-center gap-2 hover:text-[var(--green)]"><BookOpen aria-hidden="true" className="size-4 text-[var(--green)]" /> README.md</Link> : <span>{t("overview")}</span>}<span className="flex items-center gap-2 text-[var(--muted)]"><GitBranch aria-hidden="true" className="size-4" /> {revision}</span></header><div className="space-y-4 p-5"><h2 className="text-xl font-semibold">{readme?.kind === "file" ? readme.lines[0].replace(/^# /, "") : repo}</h2><p className="whitespace-pre-line text-sm leading-6 text-[var(--muted)]">{readme?.kind === "file" ? readme.lines.slice(1).join("\n").trim() : repository.description}</p><Button asChild size="sm"><Link href={treeHref(owner, repo, [], revision)}>{t("browse_code")} <ArrowRight aria-hidden="true" /></Link></Button></div></article>{preview?.kind === "file" && <CodeViewer file={preview} path={tree.previewPath} revision={revision} href={treeHref(owner, repo, tree.previewPath, revision)} />}</div><ActivityStream repo={`${owner}/${repo}`} /></div>;
}
