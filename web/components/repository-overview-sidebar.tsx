/**
 * [INPUT]: 仓库摘要、默认分支根目录许可证文件名、已发布版本与当前语言。
 * [OUTPUT]: 简介、可见性、分支、许可原文链接和按原始标签生成的发布详情链接。
 * [POS]: 仓库概览的响应式辅助栏，缺少许可文件时不推断授权条款。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { releaseHref, repositoryHref } from "@/lib/resource-routes";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { GitBranch, Scale, Tag } from "lucide-react";
import type { Repo } from "@/lib/fixtures";
import type { Release } from "@/lib/releases";
import { treeHref } from "@/lib/tree";
import { DisplayTime } from "@/components/localized-data";

type Props = {
  repo: Repo;
  licenses: string[];
  releases: (Pick<Release, "title" | "tag" | "prerelease" | "created"> & { published?: string })[];
};

export function RepositoryOverviewSidebar({ repo, licenses, releases }: Props) {
  const t = useTranslations("repository");
  const home = useTranslations("home");
  const release = useTranslations("releases");
  const path = `${repositoryHref(repo.owner, repo.name)}/releases`;
  return <aside className="min-w-0 space-y-5 [overflow-wrap:anywhere]" aria-label={t("repository_information")}>
    <section className="panel p-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="section-label">{t("about_repository")}</h2>
        <span className="border border-border px-2 py-1 text-[11px] text-muted-foreground">
          {home(repo.visibility === "PUBLIC" ? "public" : "private")}
        </span>
      </header>
      <p className="mt-3 whitespace-pre-line text-sm leading-6">{repo.description.trim() || t("no_description")}</p>
      <dl className="mt-4 space-y-3 border-t border-border pt-4 text-xs">
        <div className="flex items-start justify-between gap-3">
          <dt className="flex shrink-0 items-center gap-2 text-muted-foreground">
            <GitBranch size={14} aria-hidden />{t("default_branch")}
          </dt>
          <dd className="min-w-0 text-right font-mono">{repo.branch}</dd>
        </div>
        <div className="flex items-start justify-between gap-3">
          <dt className="flex shrink-0 items-center gap-2 text-muted-foreground">
            <Scale size={14} aria-hidden />{t("license")}
          </dt>
          <dd className="grid min-w-0 gap-2 text-right">
            {licenses.length ? licenses.map(name => (
              <Link key={name} className="terminal-link" href={treeHref(repo.owner, repo.name, [name], repo.branch)}>{name}</Link>
            )) : <span className="text-muted-foreground">{t("no_license_file")}</span>}
          </dd>
        </div>
      </dl>
      {repo.language && repo.language !== "Unknown" && (
        <p className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
          <span className="size-2 bg-primary" aria-hidden />{repo.language}
        </p>
      )}
    </section>
    <section className="panel" aria-label={t("releases")}>
      <div className="panel-heading">
        <h2 className="section-label"><Tag size={16} aria-hidden />{t("releases")}</h2>
        <Link className="terminal-link text-xs" href={path}>{t("view_all")}</Link>
      </div>
      {releases.map(item => (
        <Link key={item.tag} href={releaseHref(`${repo.owner}/${repo.name}`, item.tag)} className="block border-b border-border p-4 last:border-b-0 hover:bg-muted">
          <span className="block text-sm font-semibold text-primary">{item.title}</span>
          <span className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {item.title !== item.tag && <code>{item.tag}</code>}
            {item.prerelease && <span className="text-[var(--amber)]">{release("preview")}</span>}
            <DisplayTime value={item.published && item.published !== "0" ? item.published : item.created} />
          </span>
        </Link>
      ))}
      {!releases.length && <p className="p-4 text-sm text-muted-foreground">{t("no_releases")}</p>}
    </section>
  </aside>;
}
