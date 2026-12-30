/**
 * [INPUT]: 短路径中的仓库 owner、repo、可选路径、分支或远端可达的完整提交 SHA。
 * [OUTPUT]: 分支、目录或源码、当前路径最近提交与历史入口、双协议克隆地址和按分支归档。
 * [POS]: 仓库代码浏览路由，与总览共享代码树和源码展示。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { repositoryParams } from "../../route-params";
import { useTranslations } from "next-intl";
import { getTranslations } from "next-intl/server";
import { ChevronRight, FileText, Folder } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CodeViewer } from "@/components/code-viewer";
import { CodeRefSelector } from "@/components/code-ref-selector";
import { CloneDropdown } from "@/components/clone-dropdown";
import { LatestCommit } from "@/components/commits/history";
import { RelativeTime } from "@/components/localized-data";
import { commitHref, isCommitOid } from "@/lib/commit-links";
import { readHistory } from "@/lib/commits";
import { cloneUrls } from "@/lib/opengit/clone-urls";
import { readRemoteFile, readRemoteRefs, readRemoteRefOids, readRemoteTree, readRepository, webDataMode, type RemoteCommit } from "@/lib/opengit/data-source";
import { findTreeNode, getRepoTree, getTreeRoot, isSafeTreePath, treeHref, type TreeDirectory, type TreeNode } from "@/lib/tree";

type TreePageProps = {
  params: Promise<{ owner: string; repo: string; path?: string[] }>;
  searchParams: Promise<{ ref?: string | string[] }>;
};

type Location = { owner: string; repo: string; path: string[]; revision: string };
type DirectoryEntry = { name: string; child: TreeNode; commit?: RemoteCommit };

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

async function readDirectoryEntries(owner: string, repo: string, path: string[], revision: string, node: TreeDirectory): Promise<DirectoryEntry[]> {
  const entries = Object.entries(node.entries).sort(([a, first], [b, second]) => {
    if (first.kind === second.kind) return a.localeCompare(b);
    return first.kind === "directory" ? -1 : 1;
  });
  const result = new Array<DirectoryEntry>(entries.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, entries.length) }, async () => {
    while (next < entries.length) {
      const index = next++;
      const [name, child] = entries[index];
      let commit: RemoteCommit | undefined;
      try {
        const history = await readHistory(owner, repo, revision, [...path, name].join("/"), 1, 1);
        commit = history.commits[0];
      } catch {
        // 目录仍可浏览。提交摘要缺失时显示可读的回退状态。
      }
      result[index] = { name, child, commit };
    }
  }));
  return result;
}

function DirectoryListing({ owner, repo, path, revision, entries }: Location & { entries: DirectoryEntry[] }) {
  const t = useTranslations("repository");

  return (
    <section className="panel" aria-label={t("directory_contents")}>
      <h2 className="flex flex-wrap justify-between gap-2 border-b border-[var(--line)] px-4 py-3 text-xs text-[var(--muted)]">
        <span className="break-all">{isCommitOid(revision) ? revision : `refs/heads/${revision}`}</span>
        <span>{t("entries_count", {count: entries.length})}</span>
      </h2>
      {!!entries.length && <div className="hidden grid-cols-[minmax(13rem,1.3fr)_minmax(0,2fr)_minmax(8rem,auto)] gap-4 border-b border-[var(--line)] px-4 py-2 text-[11px] uppercase tracking-[0.12em] text-[var(--muted)] sm:grid">
        <span>{t("file_name")}</span><span>{t("latest_commit")}</span><span className="text-right">{t("last_modified")}</span>
      </div>}
      {!entries.length && <p className="px-4 py-10 text-center text-sm text-[var(--muted)]">{t("empty_directory")}</p>}
      {entries.map(({ name, child, commit }) => (
        <div key={name} role="row" className="grid grid-cols-1 gap-2 border-b border-[var(--line)] px-4 py-3.5 text-sm last:border-0 hover:bg-[var(--panel-2)] sm:grid-cols-[minmax(13rem,1.3fr)_minmax(0,2fr)_minmax(8rem,auto)] sm:items-center sm:gap-4">
          <div role="cell" className="min-w-0">
            <Link href={treeHref(owner, repo, [...path, name], revision)} aria-label={`${name} ${child.kind === "directory" ? t("directory") : `oid ${child.oid}`}`}
              className="group flex min-w-0 items-center gap-3 text-sm">
              {child.kind === "directory" ? (
                <Folder aria-hidden="true" className="size-4 shrink-0 text-[var(--green)]" />
              ) : (
                <FileText aria-hidden="true" className="size-4 shrink-0 text-[var(--blue)]" />
              )}
              <span className="min-w-0 break-all group-hover:text-[var(--green)]">{name}</span>
            </Link>
          </div>
          <div role="cell" className="min-w-0 pl-7 sm:pl-0">
            {commit ? <Link href={commitHref(owner, repo, commit.oid, revision, [...path, name].join("/"))} prefetch={false}
              className="block min-w-0 max-w-full hover:text-[var(--green)] hover:underline"
              title={`${commit.summary || t("no_commit_message")}\n${commit.author} · ${commit.oid}`}
              aria-label={`${commit.summary || t("no_commit_message")}. ${commit.author} · ${commit.oid}`}>
              <span className="block max-w-[48ch] truncate font-medium">{commit.summary || t("no_commit_message")}</span>
            </Link> : <span className="text-xs text-[var(--muted)]">{t("no_commit_info")}</span>}
          </div>
          <div role="cell" className="pl-7 text-xs text-[var(--muted)] sm:pl-0 sm:text-right">
            <span className="sm:hidden">{t("last_modified")} · </span>
            {commit ? <RelativeTime value={commit.created} /> : t("unknown_time")}
          </div>
        </div>
      ))}
    </section>
  );
}

export async function generateMetadata({ params }: TreePageProps) {
  const { owner, repo, path = [] } = await repositoryParams(params);
  return { title: (await getTranslations("repository"))("tree_title", {path: [owner, repo, ...path].join("/")}) };
}

export default async function TreePage({ params, searchParams }: TreePageProps) {
  const t = await getTranslations("repository");
  const { owner, repo, path: encodedPath = [] } = await repositoryParams(params);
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
  let refOids: Record<string, string> = {};
  let node: TreeNode | undefined;
  if (remote) {
    try {
      refs = await readRemoteRefs(owner, repo);
      refOids = await readRemoteRefOids(owner, repo);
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
  const directoryEntries = node.kind === "directory"
    ? await readDirectoryEntries(owner, repo, path, revision, node)
    : undefined;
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
        ? <DirectoryListing {...location} entries={directoryEntries ?? []} />
        : <CodeViewer file={node} owner={owner} repo={repo} path={path} revision={revision} expected={refOids[revision]} />}
    </>
  );
}
