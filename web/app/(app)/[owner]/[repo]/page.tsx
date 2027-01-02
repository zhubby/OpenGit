/**
 * [INPUT]: 短路径中的仓库所有者、名称、默认分支与配置的 Web 数据源。
 * [OUTPUT]: 支持读取失败后安全刷新，默认分支 README 和不可预览提示、提交历史入口、可选源码预览、根目录许可证链接与最近发布信息，空仓保留简介。
 * [POS]: 仓库概览路由，真实和演示仓库共用正文及缺省展示，代码统计由独立标签页读取。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { readProblem } from "@/lib/opengit/read-failure";
import { repositoryParams } from "./route-params";
import { getTranslations } from "next-intl/server";
import { BookOpen, GitBranch } from "lucide-react";
import { notFound } from "next/navigation";
import { CodeViewer } from "@/components/code-viewer";
import { HistoryLink } from "@/components/commits/history";
import { RepositoryReadme } from "@/components/repository-readme";
import { RepositoryOverviewSidebar } from "@/components/repository-overview-sidebar";
import { findTreeNode, getRepoTree, getTreeRoot } from "@/lib/tree";
import {
  WebDataSourceError, readRemoteRefs, readRemoteFile, readRemoteTree, readRepository, webDataMode,
} from "@/lib/opengit/data-source";
import { readRecentReleases } from "@/lib/releases-live/read";
import { releasesForRepo } from "@/lib/releases";

type Props = { params: Promise<{ owner: string; repo: string }> };

export async function generateMetadata({ params }: Props) {
  const { owner, repo } = await repositoryParams(params);
  return { title: (await getTranslations("repository"))("overview_title", { name: `${owner}/${repo}` }) };
}

async function overview(owner: string, repo: string, revision: string, remote: boolean) {
  try {
    const tree = remote ? await readRemoteTree(owner, repo, revision) : getRepoTree(owner, repo);
    if (!tree) notFound();
    const root = getTreeRoot(tree, revision);
    if (!root) notFound();
    const licenses = Object.keys(root.entries).filter(name =>
      root.entries[name].kind === "file" && /^(?:licen[cs]e|copying|unlicense)(?:-[a-z0-9][a-z0-9-]*(?:\.\d+)*)?(?:\.(?:txt|md|markdown|rst|adoc|mit|apache|bsd|gpl|lgpl))?$/i.test(name)
    );
    const filename = root.entries["README.md"]?.kind === "file" ? "README.md"
      : Object.keys(root.entries).find(name => name.toLowerCase() === "readme.md" && root.entries[name].kind === "file");
    const readme = filename && (remote
      ? await readRemoteFile(owner, repo, revision, [filename])
      : root.entries[filename]);
    const preview = tree.previewPath.length ? findTreeNode(root, tree.previewPath) : undefined;
    return {
      licenses,
      filename,
      unavailable: readme && readme.kind === "file" ? readme.unavailable : undefined,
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
  try {
    const t = await getTranslations("repository");
    const { owner, repo } = await repositoryParams(params);
    const remote = webDataMode() === "remote";
    const repository = await readRepository(owner, repo);
    if (!repository) notFound();
    const revision = repository.branch;

    const empty = remote && !(await readRemoteRefs(owner, repo)).length;
    const [content, releases] = await Promise.all([
      empty ? null : overview(owner, repo, revision, remote),
      remote ? readRecentReleases(owner, repo) : releasesForRepo(`${owner}/${repo}`).slice(0, 3),
    ]);
    return (
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(248px,22%)]">
        {!content ? <section className="panel p-5 [overflow-wrap:anywhere]">
          <h2 className="text-lg font-semibold">{t("empty_repository")}</h2>
          <p className="mt-3 text-sm text-muted-foreground">{t("empty_repository_hint")}</p>
          <p className="mt-3 font-mono text-sm">{owner}/{repo} · {revision}</p>
          <HistoryLink owner={owner} repo={repo} revision={revision} />
        </section> : <div className="min-w-0 space-y-6">
          <article className="panel">
            <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] px-4 py-3 text-xs">
              {content.filename ? (
                <span className="flex items-center gap-2">
                  <BookOpen aria-hidden="true" className="size-4 text-[var(--green)]" /> {content.filename}
                </span>
              ) : <span>{t("overview")}</span>}
              <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
                <span className="flex min-w-0 items-center gap-2 break-all text-[var(--muted)]">
                  <GitBranch aria-hidden="true" className="size-4 shrink-0" /> <span>{revision}</span>
                </span>
                <HistoryLink owner={owner} repo={repo} revision={revision} />
              </div>
            </header>
            {content.unavailable ? (
              <p role="status" className="p-5 text-sm text-[var(--amber)]">
                {content.unavailable === "truncated" ? t("file_too_large") : t("file_not_text")}
              </p>
            ) : content.filename && content.source.trim() ? (
              <RepositoryReadme owner={owner} repo={repo} revision={revision} filename={content.filename} source={content.source} />
            ) : (
              <div className="space-y-4 p-5">
                <h2 className="break-all text-xl font-semibold">{repo}</h2>
              </div>
            )}
          </article>
          {content.preview && <CodeViewer file={content.preview} owner={owner} repo={repo} path={content.previewPath} revision={revision} />}
        </div>}
        <RepositoryOverviewSidebar repo={repository} licenses={content?.licenses ?? []} releases={releases} />
      </div>
    );
  } catch (error) { return readProblem(error); }
}
