/**
 * [INPUT]: 仓库所有者、名称、默认分支与配置的 Web 数据源。
 * [OUTPUT]: 当前语言的仓库总览、Markdown README、可选的独立源码预览和仓库辅助信息。
 * [POS]: 仓库总览路由，真实和演示仓库共用正文及缺省展示。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { getTranslations } from "next-intl/server";
import { BookOpen, GitBranch } from "lucide-react";
import { notFound } from "next/navigation";
import { CodeViewer } from "@/components/code-viewer";
import { RepositoryReadme } from "@/components/repository-readme";
import { RepositoryOverviewSidebar } from "@/components/repository-overview-sidebar";
import { findTreeNode, getRepoTree, getTreeRoot } from "@/lib/tree";
import {
  WebDataSourceError, readRemoteRefs, readRemoteFile, readRemoteTree, readRepository, webDataMode,
} from "@/lib/opengit/data-source";
import { readLiveReleases } from "@/lib/releases-live/read";
import { releasesForRepo } from "@/lib/releases";

type Props = { params: Promise<{ owner: string; repo: string }> };

export async function generateMetadata({ params }: Props) {
  const { owner, repo } = await params;
  return { title: (await getTranslations("repository"))("overview_title", { name: `${owner}/${repo}` }) };
}

async function overview(owner: string, repo: string, revision: string, remote: boolean) {
  try {
    const tree = remote ? await readRemoteTree(owner, repo, revision) : getRepoTree(owner, repo);
    if (!tree) notFound();
    const root = getTreeRoot(tree, revision);
    if (!root) notFound();
    const filename = root.entries["README.md"]?.kind === "file" ? "README.md"
      : Object.keys(root.entries).find(name => name.toLowerCase() === "readme.md" && root.entries[name].kind === "file");
    const readme = filename && (remote
      ? await readRemoteFile(owner, repo, revision, [filename])
      : root.entries[filename]);
    const preview = tree.previewPath.length ? findTreeNode(root, tree.previewPath) : undefined;
    return {
      filename,
      source: readme && readme.kind === "file" ? readme.lines.join("\n") : "",
      preview: preview?.kind === "file" ? preview : undefined,
      previewPath: tree.previewPath,
    };
  } catch (error) {
    if (error instanceof WebDataSourceError && [401, 403, 404].includes(error.status)) notFound();
    throw error;
  }
}

export default async function RepoPage({ params }: Props) {
  const t = await getTranslations("repository");
  const { owner, repo } = await params;
  const remote = webDataMode() === "remote";
  const repository = await readRepository(owner, repo);
  if (!repository) notFound();
  const revision = repository.branch;

  if (remote && !(await readRemoteRefs(owner, repo)).length) {
    return (
      <section className="panel p-5">
        <h2 className="text-lg font-semibold">{t("empty_repository")}</h2>
        <p className="mt-3 text-sm text-muted-foreground">{t("empty_repository_hint")}</p>
        <p className="mt-3 font-mono text-sm">{owner}/{repo} · {revision}</p>
      </section>
    );
  }

  const { filename, source, preview, previewPath } = await overview(owner, repo, revision, remote);
  const releases = remote ? await readLiveReleases(owner, repo) : releasesForRepo(`${owner}/${repo}`);
  // OpenGit 初始化的 README 只有一个标题，仓库描述仍以独立纯文本展示。
  const titleOnly = /^#\s+[^\n]+$/.test(source.trim());
  return (
    <div className="mx-auto grid max-w-[1120px] items-start gap-6 xl:grid-cols-[minmax(0,1fr)_280px]">
      <div className="min-w-0 space-y-6">
        <article className="panel">
          <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] px-4 py-3 text-xs">
            {filename ? (
              <span className="flex items-center gap-2">
                <BookOpen aria-hidden="true" className="size-4 text-[var(--green)]" /> {filename}
              </span>
            ) : <span>{t("overview")}</span>}
            <span className="flex min-w-0 items-center gap-2 break-all text-[var(--muted)]">
              <GitBranch aria-hidden="true" className="size-4" /> {revision}
            </span>
          </header>
          {filename && source.trim() ? (
            <>
              <RepositoryReadme owner={owner} repo={repo} revision={revision} filename={filename} source={source} />
              {titleOnly && repository.description && (
                <p className="whitespace-pre-line px-5 pb-5 text-sm leading-6 text-muted-foreground">{repository.description}</p>
              )}
            </>
          ) : (
            <div className="space-y-4 p-5">
              <h2 className="text-xl font-semibold">{repo}</h2>
              <p className="whitespace-pre-line text-sm leading-6 text-[var(--muted)]">{repository.description}</p>
            </div>
          )}
        </article>
        {preview && <CodeViewer file={preview} path={previewPath} revision={revision} />}
      </div>
      <RepositoryOverviewSidebar repo={repository} releases={releases} />
    </div>
  );
}
