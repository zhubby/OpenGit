/**
 * [INPUT]: 短路径中的仓库、完整提交 SHA、历史列表上下文与可选的直接父提交。
 * [OUTPUT]: 提交说明、作者、父提交导航及有界的单次提交差异。
 * [POS]: 仓库代码分区的服务端详情页，分支和路径只用于返回历史。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { repositoryParams } from "../../route-params";
import { GitCommit, GitMerge } from "lucide-react";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CommitDiff } from "@/components/commits/commit-diff";
import { CopySha } from "@/components/commits/copy-sha";
import { HistoryLink } from "@/components/commits/history";
import { DisplayTime } from "@/components/localized-data";
import { Avatar } from "@/components/pixels";
import { commitHref, isCommitOid } from "@/lib/commit-links";
import { readCommit } from "@/lib/commits";
import { readRepository } from "@/lib/opengit/data-source";
import { isSafeTreePath } from "@/lib/tree";

type Props = {
  params: Promise<{ owner: string; repo: string; oid: string }>;
  searchParams: Promise<{ ref?: string | string[]; path?: string | string[]; parent?: string | string[] }>;
};

export async function generateMetadata({ params }: Props) {
  const { owner, repo, oid } = await repositoryParams(params);
  const t = await getTranslations("commit");
  return { title: t("page_title", { name: `${owner}/${repo}`, sha: oid.slice(0, 7) }) };
}

export default async function CommitPage({ params, searchParams }: Props) {
  const { owner, repo, oid } = await repositoryParams(params);
  const { ref, path = "", parent } = await searchParams;
  if (!isCommitOid(oid) || Array.isArray(ref) || Array.isArray(path) || Array.isArray(parent)
    || (parent !== undefined && !isCommitOid(parent)) || (path && !isSafeTreePath(path.split("/")))) notFound();
  const project = await readRepository(owner, repo);
  if (!project) notFound();
  const commit = await readCommit(owner, repo, oid, parent);
  if (!commit) notFound();
  const t = await getTranslations("commit");
  const history = await getTranslations("history");
  const revision = ref || project.branch;
  const { summary, author, parents, message, created, patch, truncated } = commit;
  const body = message.startsWith(summary) ? message.slice(summary.length).trim() : message.trim();
  const base = parent ?? parents[0];
  const Icon = parents.length > 1 ? GitMerge : GitCommit;

  return <>
    <div className="mb-3 flex flex-wrap items-center gap-x-4">
      <HistoryLink owner={owner} repo={repo} revision={revision} path={path} />
      {path && <code className="break-all text-xs text-muted-foreground">{path}</code>}
    </div>
    <article className="panel min-w-0">
      <div className="p-4 sm:p-5">
        <h1 className="text-xl font-semibold leading-snug sm:text-2xl"><bdi>{summary || history("no_message")}</bdi></h1>
        {body && <p className="mt-3 max-h-60 overflow-auto whitespace-pre-wrap text-sm leading-6 text-muted-foreground">{body}</p>}
        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
          <Avatar name={author} />
          <bdi className="max-w-full break-all text-sm font-semibold">{author || history("no_author")}</bdi>
          <span className="text-muted-foreground"><DisplayTime value={created} /></span>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-border bg-background px-4 py-2 text-xs text-muted-foreground">
        <div className="flex min-w-0 max-w-full items-center gap-2">
          <Icon size={16} aria-label={t("sha")} />
          <code className="break-all text-foreground">{oid}</code>
          <CopySha key={oid} oid={oid} />
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {parents.length ? t("parents", { count: parents.length }) : t("initial")}
          {parents.map(id => <Link key={id} prefetch={false} title={id} className="py-2 font-mono text-primary hover:underline"
            href={commitHref(owner, repo, id, revision, path)}>{id.slice(0, 7)}</Link>)}
        </div>
      </div>
    </article>
    {parents.length > 1 && <nav aria-label={t("compare")} className="mt-4 flex flex-wrap items-center gap-2 text-xs">
      <span className="mr-1 text-muted-foreground">{t("compare")}</span>
      {parents.map((id, index) => <Link key={id} prefetch={false} title={id} aria-current={id === base ? "page" : undefined}
        className="border border-border px-3 py-2 font-mono hover:border-primary aria-[current]:bg-muted aria-[current]:text-primary"
        href={commitHref(owner, repo, oid, revision, path, id)}>{index + 1} · {id.slice(0, 7)}</Link>)}
    </nav>}
    <CommitDiff key={oid + base} patch={patch} truncated={truncated} />
  </>;
}
