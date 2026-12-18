/**
 * [INPUT]: 仓库 owner、repo、可选路径和单个 ref 参数。
 * [OUTPUT]: 保留分支的路径导航、目录或只读源码，未知资源返回 404。
 * [POS]: 仓库代码浏览路由，与总览共享代码树和源码展示。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { ChevronRight, Download, FileText, Folder, GitBranch } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CodeViewer } from "@/components/code-viewer";
import { Button } from "@/components/ui/button";
import { repos } from "@/lib/fixtures";
import { findTreeNode, getRepoTree, getTreeRoot, treeHref, type TreeDirectory } from "@/lib/tree";

type TreePageProps = {
  params: Promise<{ owner: string; repo: string; path?: string[] }>;
  searchParams: Promise<{ ref?: string | string[] }>;
};

type Location = { owner: string; repo: string; path: string[]; revision: string };

function Breadcrumbs({ owner, repo, path, revision }: Location) {
  return (
    <nav aria-label="Code path" className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
      <Link href={treeHref(owner, repo, [], revision)} aria-current={path.length ? undefined : "page"}
        className="py-2 text-[var(--green)] hover:underline">
        ROOT
      </Link>
      {path.map((segment, index) => (
        <span key={index} className="flex min-w-0 items-center gap-2">
          <ChevronRight aria-hidden="true" className="size-3 shrink-0 text-[var(--muted)]" />
          {index === path.length - 1 ? (
            <span aria-current="page" className="break-all">{segment}</span>
          ) : (
            <Link href={treeHref(owner, repo, path.slice(0, index + 1), revision)}
              className="break-all py-2 text-[var(--green)] hover:underline">
              {segment}
            </Link>
          )}
        </span>
      ))}
    </nav>
  );
}

function DirectoryListing({ owner, repo, path, revision, node }: Location & { node: TreeDirectory }) {
  const entries = Object.entries(node.entries).sort(([a, first], [b, second]) => {
    if (first.kind === second.kind) return a.localeCompare(b);
    return first.kind === "directory" ? -1 : 1;
  });

  return (
    <section className="panel" aria-label="Directory contents">
      <h2 className="flex flex-wrap justify-between gap-2 border-b border-[var(--line)] px-4 py-3 text-xs text-[var(--muted)]">
        <span className="break-all">refs/heads/{revision}</span>
        <span>{entries.length} {entries.length === 1 ? "entry" : "entries"}</span>
      </h2>
      {!entries.length && <p className="px-4 py-10 text-center text-sm text-[var(--muted)]">Empty directory</p>}
      {entries.map(([name, child]) => (
        <Link key={name} href={treeHref(owner, repo, [...path, name], revision)}
          className="group flex items-center gap-3 border-b border-[var(--line)] px-4 py-3.5 text-sm last:border-0 hover:bg-[var(--panel-2)]">
          {child.kind === "directory" ? (
            <Folder aria-hidden="true" className="size-4 shrink-0 text-[var(--green)]" />
          ) : (
            <FileText aria-hidden="true" className="size-4 shrink-0 text-[var(--blue)]" />
          )}
          <span className="min-w-0 flex-1 break-all group-hover:text-[var(--green)]">{name}</span>
          <span className="shrink-0 text-xs text-[var(--muted)]">
            {child.kind === "directory" ? "directory" : `oid ${child.oid}`}
          </span>
        </Link>
      ))}
    </section>
  );
}

export default async function TreePage({ params, searchParams }: TreePageProps) {
  const { owner, repo, path = [] } = await params;
  const { ref } = await searchParams;
  const repository = repos.find((item) => item.owner === owner && item.name === repo);
  const tree = getRepoTree(owner, repo);
  if (!repository || !tree || Array.isArray(ref)) notFound();

  const revision = ref ?? repository.branch;
  const root = getTreeRoot(tree, revision);
  const node = root && findTreeNode(root, path);
  if (!node) notFound();
  const location = { owner, repo, path, revision };

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Repository ref" className="flex flex-wrap items-center gap-2">
          <GitBranch aria-hidden="true" className="size-4 text-[var(--muted)]" />
          {Object.keys(tree.roots).map((branch) => (
            <Button asChild size="sm" variant={revision === branch ? "default" : "outline"} key={branch}>
              <Link href={treeHref(owner, repo, path, branch)} aria-current={revision === branch ? "page" : undefined}>
                {branch}
              </Link>
            </Button>
          ))}
        </nav>
        <Button size="sm" variant="outline" disabled title="Archive downloads are unavailable in this demo">
          <Download aria-hidden="true" /> Archive
        </Button>
      </div>
      <div className="mb-3"><Breadcrumbs {...location} /></div>
      {node.kind === "directory" ? (
        <DirectoryListing {...location} node={node} />
      ) : (
        <CodeViewer file={node} path={path} revision={revision} />
      )}
    </>
  );
}
