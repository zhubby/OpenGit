/**
 * [INPUT]: 短路径中的仓库标识、可选分支或可达提交 SHA、未编码的文件或目录路径与正整数页码。
 * [OUTPUT]: 当前分支按路径筛选的提交历史、前后页导航和空仓提示。
 * [POS]: 仓库代码分区的服务端历史路由，保留已删除文件的查询能力。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { repositoryParams } from "../route-params";
import { ChevronLeft, ChevronRight, Code2, ListFilter } from "lucide-react";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CodeRefSelector } from "@/components/code-ref-selector";
import { HistoryTimeline } from "@/components/commits/history";
import { Button } from "@/components/ui/button";
import { historyHref, isCommitOid } from "@/lib/commit-links";
import { readHistory } from "@/lib/commits";
import { readRemoteRefs, readRepository, WebDataSourceError, webDataMode } from "@/lib/opengit/data-source";
import { getRepoTree, isSafeTreePath, treeHref } from "@/lib/tree";

type Props = {
  params: Promise<{ owner: string; repo: string }>;
  searchParams: Promise<{ ref?: string | string[]; path?: string | string[]; page?: string | string[] }>;
};

export async function generateMetadata({ params }: Props) {
  const { owner, repo } = await repositoryParams(params);
  return { title: (await getTranslations("history"))("page_title", { name: `${owner}/${repo}` }) };
}

function historyError(error: unknown): never {
  if (error instanceof WebDataSourceError && [400, 401, 403, 404].includes(error.status)) notFound();
  throw error;
}

export default async function CommitHistoryPage({ params, searchParams }: Props) {
  const t = await getTranslations("history");
  const repository = await getTranslations("repository");
  const { owner, repo } = await repositoryParams(params);
  const { ref, path = "", page: rawPage = "1" } = await searchParams;
  if (Array.isArray(ref) || Array.isArray(path) || Array.isArray(rawPage)) notFound();
  const page = Number(rawPage);
  if (!/^[1-9]\d*$/.test(rawPage) || !Number.isSafeInteger(page * 30)) notFound();
  const segments = path ? path.split("/") : [];
  if (Buffer.byteLength(path) > 4096 || !isSafeTreePath(segments) || segments.some(part => part.toLowerCase() === ".git")) notFound();

  const project = await readRepository(owner, repo);
  if (!project) notFound();
  const revision = ref ?? project.branch;
  const remote = webDataMode() === "remote";
  const refs = remote
    ? await readRemoteRefs(owner, repo).catch(historyError)
    : Object.keys(getRepoTree(owner, repo)?.roots ?? {});
  const pinned = remote && isCommitOid(revision) && !refs.includes(revision);
  if (refs.length ? !pinned && !refs.includes(revision) : revision !== project.branch) notFound();

  const heading = <h1 className="text-2xl font-semibold sm:text-3xl">{t("title")}</h1>;
  if (!refs.length) return <>
    {heading}
    <section className="panel mt-5 p-5">
      <h2 className="font-semibold">{repository("empty_repository")}</h2>
      <p className="mt-2 text-sm text-muted-foreground">{repository("empty_repository_hint")}</p>
    </section>
  </>;

  const { commits, more, truncated, unavailable } = await readHistory(owner, repo, revision, path, page);
  if (pinned && unavailable) notFound();
  return <>
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
      {heading}
      <Link href={treeHref(owner, repo, [], revision)} className="terminal-link inline-flex min-h-9 items-center gap-2">
        <Code2 size={16} aria-hidden />{t("browse")}
      </Link>
    </div>
    <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center">
      <nav aria-label={repository("repository_ref")} className="min-w-0 sm:max-w-64 sm:flex-1">
        <CodeRefSelector owner={owner} repo={repo} path={segments} revision={revision} refs={refs} view="history" />
      </nav>
      <form method="get" className="flex min-w-0 flex-1 items-center gap-2">
        <input type="hidden" name="ref" value={revision} />
        <label className="flex h-9 min-w-0 flex-1 items-center gap-2 border border-border bg-card px-3 focus-within:border-primary">
          <ListFilter size={15} aria-hidden className="text-primary" />
          <input key={path} name="path" defaultValue={path} placeholder={t("filter_path")} aria-label={t("filter_path")}
            spellCheck={false} maxLength={4096} className="min-w-0 flex-1 font-mono text-xs focus:outline-none" />
        </label>
        <Button type="submit" variant="outline" size="sm">{t("filter")}</Button>
      </form>
      {path && <Link className="terminal-link inline-flex min-h-9 items-center" href={historyHref(owner, repo, revision)}>
        {t("all")}
      </Link>}
    </div>
    {truncated && <p role="status" className="mb-4 text-sm text-[var(--amber)]">{t("truncated")}</p>}
    {unavailable && <p role="alert" className="panel px-4 py-10 text-center text-sm text-[var(--amber)]">{t("unavailable")}</p>}
    {!commits.length && !truncated && !unavailable && <p className="panel px-4 py-10 text-center text-sm text-muted-foreground">
      {path && page === 1 ? t("empty_path") : t("empty")}
    </p>}
    <HistoryTimeline owner={owner} repo={repo} revision={revision} path={path} commits={commits} />
    {(page > 1 || more) && (
      <nav aria-label={t("pages")} className="mt-6 flex flex-wrap items-center justify-center gap-4 text-xs">
        {page > 1 && <Button asChild variant="outline" size="sm">
          <Link href={historyHref(owner, repo, revision, path, page - 1)} rel="prev">
            <ChevronLeft aria-hidden />{t("newer")}
          </Link>
        </Button>}
        <span className="text-muted-foreground">{t("page", { page })}</span>
        {more && <Button asChild variant="outline" size="sm">
          <Link href={historyHref(owner, repo, revision, path, page + 1)} rel="next">
            {t("older")}<ChevronRight aria-hidden />
          </Link>
        </Button>}
      </nav>
    )}
  </>;
}
