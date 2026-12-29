/**
 * [INPUT]: 仓库、分支、未编码的可选路径与 Git 顺序的提交摘要。
 * [OUTPUT]: 历史入口、最近提交和按 UTC 日期分组的列表，匹配的作者账号可打开个人资料。
 * [POS]: 仓库概览、代码浏览和提交历史共用的服务端展示。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { GitCommit, History } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { commitHref, historyHref } from "@/lib/commit-links";
import type { RemoteCommit } from "@/lib/opengit/data-source";
import { ownerHref } from "@/lib/resource-routes";
import { Avatar } from "@/components/pixels";
import { CopySha } from "./copy-sha";

type Location = { owner: string; repo: string; revision: string; path?: string };

export function CommitAuthor({ commit, detail = false }: { commit: RemoteCommit; detail?: boolean }) {
  const t = useTranslations("history");
  const { author, authorLogin } = commit;
  // Git 原始署名可以与平台上任意用户同名，只有服务端匹配的账号才显示头像和链接。
  const signature = <bdi title={author} className={detail ? "max-w-full break-all text-sm font-semibold" : "max-w-full truncate text-foreground"}>
    {author || t("no_author")}
  </bdi>;
  if (!authorLogin) return signature;
  return <>
    <Link href={ownerHref(authorLogin)} prefetch={false}
      className={`inline-flex min-w-0 max-w-full items-center gap-1.5 font-semibold text-primary hover:underline [&_svg]:shrink-0 ${detail ? "" : "[&_svg]:size-5"}`}>
      <Avatar name={authorLogin} />
      <bdi className="truncate">@{authorLogin}</bdi>
    </Link>
    {author && author !== authorLogin && signature}
  </>;
}

export function HistoryLink({ owner, repo, revision, path }: Location) {
  const t = useTranslations("history");
  return (
    <Link href={historyHref(owner, repo, revision, path)}
      className="inline-flex min-h-9 shrink-0 items-center gap-2 text-xs font-semibold text-primary hover:underline">
      <History aria-hidden size={15} />{t("title")}
    </Link>
  );
}

function commitDate(commit: RemoteCommit) {
  const date = new Date(Number(commit.created) * 1000);
  return commit.created && Number.isFinite(date.getTime()) ? date : null;
}

function CommitRow({ owner, repo, revision, path, commit, latest }: Location & { commit: RemoteCommit; latest?: boolean }) {
  const t = useTranslations("history");
  const format = useFormatter();
  const href = commitHref(owner, repo, commit.oid, revision, path);
  const date = commitDate(commit);
  return (
    <div className={latest ? "contents" : "flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:gap-4"}>
      <div className="min-w-0 max-sm:w-full sm:flex-1">
        <Link href={href} prefetch={false} title={commit.summary}
          className="line-clamp-2 text-sm font-semibold text-foreground hover:text-primary hover:underline [overflow-wrap:anywhere]">
          <bdi>{commit.summary || t("no_message")}</bdi>
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <CommitAuthor commit={commit} />
          {date ? (
            <time dateTime={date.toISOString()} title={date.toISOString()}>
              {format.dateTime(date, {
                ...(latest ? { year: "numeric", month: "short", day: "numeric" } : {}),
                hour: "2-digit", minute: "2-digit", timeZone: "UTC",
              })} UTC
            </time>
          ) : t("unknown_time")}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Link href={href} prefetch={false} title={commit.oid}
          className="inline-flex h-9 items-center gap-2 border border-border px-2.5 font-mono text-xs text-primary hover:border-primary">
          <GitCommit aria-hidden size={15} />{commit.oid.slice(0, 7)}
        </Link>
        <CopySha key={commit.oid} oid={commit.oid} />
      </div>
    </div>
  );
}

export function LatestCommit({ commit, ...location }: Location & { commit?: RemoteCommit }) {
  const t = useTranslations("history");
  return (
    <section aria-label={t("latest")} className="panel mb-3 flex flex-wrap items-center justify-between gap-x-2 gap-y-2 px-3 py-2.5 sm:gap-x-4 sm:px-4">
      {commit && <CommitRow {...location} commit={commit} latest />}
      <HistoryLink {...location} />
    </section>
  );
}

export function HistoryTimeline({ commits, ...location }: Location & { commits: RemoteCommit[] }) {
  const t = useTranslations("history");
  const format = useFormatter();
  // 作者时钟可能不连续。只合并相邻的同日提交，保留 Git 返回的顺序。
  const groups: { day: string; commits: RemoteCommit[] }[] = [];
  for (const commit of commits) {
    const day = commitDate(commit)?.toISOString().split("T")[0] ?? "";
    const previous = groups.at(-1);
    if (previous?.day === day) previous.commits.push(commit);
    else groups.push({ day, commits: [commit] });
  }
  return groups.map(group => (
    <section key={group.commits[0].oid} className="relative pb-6 last:pb-0 sm:ml-2 sm:border-l sm:border-border sm:pl-6">
      <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold">
        <GitCommit aria-hidden size={20} className="bg-background text-primary sm:absolute sm:-left-2.5" />
        {group.day ? (
          <time dateTime={group.day}>
            {format.dateTime(new Date(group.day), { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" })}
          </time>
        ) : t("unknown_time")}
      </h2>
      <ol className="panel divide-y divide-border">
        {group.commits.map(commit => (
          <li key={commit.oid} className="px-3 py-3.5 hover:bg-muted sm:px-4">
            <CommitRow {...location} commit={commit} />
          </li>
        ))}
      </ol>
    </section>
  ));
}
