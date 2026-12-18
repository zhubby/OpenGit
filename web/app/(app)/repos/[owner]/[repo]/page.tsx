/**
 * [INPUT]: 仓库 owner、repo 和默认分支。
 * [OUTPUT]: 当前仓库的 README、源码入口和活动。
 * [POS]: 仓库总览从代码树取材，与代码浏览页共享数据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { ArrowRight, BookOpen, GitBranch } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActivityStream } from "@/components/app-shell";
import { CodeViewer } from "@/components/code-viewer";
import { Button } from "@/components/ui/button";
import { repos } from "@/lib/fixtures";
import { findTreeNode, getRepoTree, getTreeRoot, treeHref } from "@/lib/tree";

export default async function RepoPage({ params }: { params: Promise<{ owner: string; repo: string }> }) {
  const { owner, repo } = await params;
  const repository = repos.find((item) => item.owner === owner && item.name === repo);
  const tree = getRepoTree(owner, repo);
  if (!repository || !tree) notFound();

  const revision = repository.branch;
  const root = getTreeRoot(tree, revision);
  if (!root) notFound();
  const readme = findTreeNode(root, ["README.md"]);
  const preview = findTreeNode(root, tree.previewPath);

  return (
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
      <div className="min-w-0 space-y-6">
        <article className="panel">
          <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] px-4 py-3 text-xs">
            {readme?.kind === "file" ? (
              <Link href={treeHref(owner, repo, ["README.md"], revision)} className="flex items-center gap-2 hover:text-[var(--green)]">
                <BookOpen aria-hidden="true" className="size-4 text-[var(--green)]" /> README.md
              </Link>
            ) : <span>Overview</span>}
            <span className="flex items-center gap-2 text-[var(--muted)]">
              <GitBranch aria-hidden="true" className="size-4" /> {revision}
            </span>
          </header>
          <div className="space-y-4 p-5">
            <h2 className="text-xl font-semibold">
              {readme?.kind === "file" ? readme.lines[0].replace(/^# /, "") : repo}
            </h2>
            <p className="whitespace-pre-line text-sm leading-6 text-[var(--muted)]">
              {readme?.kind === "file" ? readme.lines.slice(1).join("\n").trim() : repository.description}
            </p>
            <Button asChild size="sm">
              <Link href={treeHref(owner, repo, [], revision)}>Browse code <ArrowRight aria-hidden="true" /></Link>
            </Button>
          </div>
        </article>
        {preview?.kind === "file" && (
          <CodeViewer
            file={preview}
            path={tree.previewPath}
            revision={revision}
            href={treeHref(owner, repo, tree.previewPath, revision)}
          />
        )}
      </div>
      <ActivityStream repo={`${owner}/${repo}`} />
    </div>
  );
}
