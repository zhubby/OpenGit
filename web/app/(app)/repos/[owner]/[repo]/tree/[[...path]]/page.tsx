/**
 * [INPUT]: 仓库 owner、repo、可选路径和单个 ref 参数。
 * [OUTPUT]: 当前语言的单次解码路由路径并展示分支、目录或源码，未知资源返回 404。
 * [POS]: 仓库代码浏览路由，与总览共享代码树和源码展示。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { useTranslations } from "next-intl";
import { getTranslations } from "next-intl/server";
import { ChevronRight, Download, FileText, Folder, GitBranch } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CodeViewer } from "@/components/code-viewer";
import { Button } from "@/components/ui/button";
import { repos } from "@/lib/fixtures";
import { readRemoteFile, readRemoteRefs, readRemoteTree, readRepository, webDataMode } from "@/lib/opengit/data-source";
import { findTreeNode, getRepoTree, getTreeRoot, treeHref, type TreeDirectory } from "@/lib/tree";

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
        <span className="break-all">refs/heads/{revision}</span>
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
  if (path.some(segment => !segment || segment === "." || segment === ".." || /[/\\\u0000]/.test(segment))) notFound();
  const { ref } = await searchParams;
  if (Array.isArray(ref)) notFound();
  const remote = webDataMode() === "remote";
  const repository = remote ? await readRepository(owner, repo) : repos.find((item) => item.owner === owner && item.name === repo);
  if (!repository) notFound();
  const revision = ref ?? repository.branch;
  if (remote) {
    try {
      const refs = await readRemoteRefs(owner, repo);
      if (!refs.includes(revision)) notFound();
      const location = { owner, repo, path, revision };
      let node: import("@/lib/tree").TreeDirectory | undefined;
      let file: import("@/lib/tree").TreeFile | undefined;
      try { node = getTreeRoot(await readRemoteTree(owner, repo, revision, path), revision); }
      catch { if (path.length) file = await readRemoteFile(owner, repo, revision, path); }
      if (!node && !file) notFound();
      return <><div className="mb-3 flex flex-wrap items-center justify-between gap-3"><nav aria-label={t("repository_ref")} className="flex flex-wrap items-center gap-2"><GitBranch aria-hidden="true" className="size-4 text-[var(--muted)]" />{refs.map((branch) => <Button asChild size="sm" variant={revision === branch ? "default" : "outline"} key={branch}><Link href={treeHref(owner, repo, path, branch)} aria-current={revision === branch ? "page" : undefined}>{branch}</Link></Button>)}</nav><Button asChild size="sm" variant="outline"><a href={`/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/archive?ref=${encodeURIComponent(revision)}`} download><Download aria-hidden="true" /> {t("archive")}</a></Button></div><div className="mb-3"><Breadcrumbs {...location} /></div>{file ? <CodeViewer file={file} path={path} revision={revision} /> : <DirectoryListing {...location} node={node!} />}</>;
    } catch { notFound(); }
  }
  const tree = getRepoTree(owner, repo); if (!tree) notFound();
  const root = getTreeRoot(tree, revision); const node = root && findTreeNode(root, path); if (!node) notFound();
  const location = { owner, repo, path, revision };
  return <><div className="mb-3 flex flex-wrap items-center justify-between gap-3"><nav aria-label={t("repository_ref")} className="flex flex-wrap items-center gap-2"><GitBranch aria-hidden="true" className="size-4 text-[var(--muted)]" />{Object.keys(tree.roots).map((branch) => <Button asChild size="sm" variant={revision === branch ? "default" : "outline"} key={branch}><Link href={treeHref(owner, repo, path, branch)} aria-current={revision === branch ? "page" : undefined}>{branch}</Link></Button>)}</nav><Button size="sm" variant="outline" disabled title={t("archive_downloads_are_unavailable_in_this_demo")}><Download aria-hidden="true" /> {t("archive")}</Button></div><div className="mb-3"><Breadcrumbs {...location} /></div>{node.kind === "directory" ? <DirectoryListing {...location} node={node} /> : <CodeViewer file={node} path={path} revision={revision} />}</>;
}
