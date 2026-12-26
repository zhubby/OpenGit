/**
 * [INPUT]: 仓库 owner、repo、可选路径、分支或远端可达的完整提交 SHA。
 * [OUTPUT]: 分支、目录或源码、当前路径最近提交与历史入口、双协议克隆地址和按分支归档。
 * [POS]: 仓库代码浏览路由，与总览共享代码树和源码展示。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { useTranslations } from "next-intl";
import { getTranslations } from "next-intl/server";
import { ChevronRight, FileText, Folder } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CodeViewer } from "@/components/code-viewer";
import { CodeRefSelector } from "@/components/code-ref-selector";
import { CloneDropdown } from "@/components/clone-dropdown";
import { LatestCommit } from "@/components/commits/history";
import { isCommitOid } from "@/lib/commit-links";
import { readHistory } from "@/lib/commits";
import { cloneUrls } from "@/lib/opengit/clone-urls";
import { readRemoteFile, readRemoteRefs, readRemoteTree, readRepository, webDataMode } from "@/lib/opengit/data-source";
import { findTreeNode, getRepoTree, getTreeRoot, isSafeTreePath, treeHref, type TreeDirectory, type TreeNode } from "@/lib/tree";

type TreePageProps = {
  params: Promise<{ owner: string; repo: string; path?: string[] }>;
  searchParams: Promise<{ ref?: string | string[] }>;
};

type Location = { owner: string; repo: string; path: string[]; revision: string };

function Breadcrumbs({ owner, repo, path, revision }: Location) {
  const t = useTranslations("repository");
  return (
    <nav aria-label={t("code_path")} className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
      <Link href={treeHref(owner, repo, [], revision)} aria-current={path.length ? undefined : "page"}
        className="py-2 text-[var(--green)] hover:underline">
        {t("root")}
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
  const t = useTranslations("repository");
  const entries = Object.entries(node.entries).sort(([a, first], [b, second]) => {
    if (first.kind === second.kind) return a.localeCompare(b);
    return first.kind === "directory" ? -1 : 1;
  });

  return (
    <section className="panel" aria-label={t("directory_contents")}>
      <h2 className="flex flex-wrap justify-between gap-2 border-b border-[var(--line)] px-4 py-3 text-xs text-[var(--muted)]">
        <span className="break-all">{isCommitOid(revision) ? revision : `refs/heads/${revision}`}</span>
        <span>{t("entries_count", {count: entries.length})}</span>
      </h2>
      {!entries.length && <p className="px-4 py-10 text-center text-sm text-[var(--muted)]">{t("empty_directory")}</p>}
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
            {child.kind === "directory" ? t("directory") : `oid ${child.oid}`}
          </span>
        </Link>
      ))}
    </section>
  );
}

export async function generateMetadata({ params }: TreePageProps) {
  const { owner, repo, path = [] } = await params;
  return { title: (await getTranslations("repository"))("tree_title", {path: [owner, repo, ...path].join("/")}) };
}

export default async function TreePage({ params, searchParams }: TreePageProps) {
  const t = await getTranslations("repository");
  const { owner, repo, path: encodedPath = [] } = await params;
  let path: string[];
  try { path = encodedPath.map(decodeURIComponent); } catch { notFound(); }
  if (!isSafeTreePath(path)) notFound();
  const { ref } = await searchParams;
  if (Array.isArray(ref)) notFound();
  const remote = webDataMode() === "remote";
  const repository = await readRepository(owner, repo);
  if (!repository) notFound();
  const revision = ref ?? repository.branch;
  const location = { owner, repo, path, revision };
  let refs: string[];
  let node: TreeNode | undefined;
  if (remote) {
    try {
      refs = await readRemoteRefs(owner, repo);
      if (!refs.includes(revision) && !isCommitOid(revision)) notFound();
      try {
        node = getTreeRoot(await readRemoteTree(owner, repo, revision, path), revision);
      } catch {
        if (path.length) node = await readRemoteFile(owner, repo, revision, path);
      }
    } catch { notFound(); }
  } else {
    const tree = getRepoTree(owner, repo);
    if (!tree) notFound();
    refs = Object.keys(tree.roots);
    const root = getTreeRoot(tree, revision);
    node = root && findTreeNode(root, path);
  }
  if (!node) notFound();
  const currentPath = path.join("/");
  // 路径授权允许看文件时，服务端仍可能单独禁止读取提交摘要。
  const latest = await readHistory(owner, repo, revision, currentPath, 1, 1);
  const archiveHref = remote && refs.includes(revision)
    ? `/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/archive?ref=${encodeURIComponent(revision)}`
    : undefined;
  return (
    <>
      <div className="mb-3 flex items-center justify-between gap-3">
        <nav className="min-w-0 max-w-64 flex-1" aria-label={t("repository_ref")}>
          <CodeRefSelector {...location} refs={refs} />
        </nav>
        <CloneDropdown key={revision} urls={cloneUrls(repository.owner, repository.name)}
          revision={revision} archiveHref={archiveHref} />
      </div>
      <div className="mb-3"><Breadcrumbs {...location} /></div>
      {!latest.unavailable && <LatestCommit {...location} path={currentPath} commit={latest.commits[0]} />}
      {node.kind === "directory"
        ? <DirectoryListing {...location} node={node} />
        : <CodeViewer file={node} owner={owner} repo={repo} path={path} revision={revision} />}
    </>
  );
}
