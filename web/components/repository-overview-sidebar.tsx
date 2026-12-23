/**
 * [INPUT]: 仓库摘要、默认分支、Release 列表和当前语言。
 * [OUTPUT]: GitHub 风格的仓库简介、元信息与最近 Release 侧栏。
 * [POS]: 仓库概览页右侧辅助信息，不包含活动流。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Archive, GitBranch, Scale, Star } from "lucide-react";
import type { Repo } from "@/lib/fixtures";
import type { Release } from "@/lib/releases";
import { DisplayTime } from "@/components/localized-data";

export function RepositoryOverviewSidebar({ repo, releases }: { repo: Repo; releases: Release[] }) {
  const t = useTranslations("repository");
  const path = `${repo.owner}/${repo.name}`;
  return <aside className="min-w-0 space-y-5" aria-label={t("repository_information")}>
    <section className="panel p-5">
      <h2 className="section-label mb-3">{t("about_repository")}</h2>
      <p className="whitespace-pre-line text-sm leading-6 text-muted-foreground">{repo.description || t("no_description")}</p>
      <dl className="mt-5 space-y-3 border-t border-border pt-4 text-xs">
        <div className="flex items-center gap-2"><GitBranch size={14} className="text-primary" aria-hidden /><dt className="text-muted-foreground">{t("default_branch")}</dt><dd className="ml-auto font-mono text-foreground">{repo.branch}</dd></div>
        <div className="flex items-center gap-2"><Scale size={14} className="text-primary" aria-hidden /><dt className="text-muted-foreground">{t("license")}</dt><dd className="ml-auto text-foreground">{t("license_mit")}</dd></div>
        <div className="flex items-center gap-2"><Star size={14} className="text-[var(--amber)]" aria-hidden /><dt className="text-muted-foreground">{t("stars")}</dt><dd className="ml-auto text-foreground">{repo.stars === null ? "—" : repo.stars}</dd></div>
      </dl>
      <div className="mt-4 flex flex-wrap gap-2 text-[11px] text-muted-foreground">
        <span className="border border-border px-2 py-1">{repo.visibility}</span>
        <span className="border border-border px-2 py-1">{repo.language}</span>
      </div>
    </section>
    <section className="panel" aria-label={t("releases")}>
      <div className="panel-heading"><h2 className="section-label"><Archive size={16} aria-hidden />{t("releases")}</h2><Link className="terminal-link text-xs" href={`/repos/${path}/releases`}>{t("view_all")}</Link></div>
      {releases.slice(0, 3).map(item => <Link key={item.key} href={`/repos/${path}/releases/${item.key}`} className="block border-b border-border px-4 py-4 last:border-b-0 hover:bg-muted sm:px-5">
        <span className="flex items-center gap-2 text-sm font-semibold text-primary"><span className="truncate">{item.title}</span><code className="shrink-0 border border-border px-1.5 py-0.5 text-xs">{item.tag}</code></span>
        <span className="mt-1 block text-xs text-muted-foreground">{item.author} · <DisplayTime value={item.created} /></span>
      </Link>)}
      {!releases.length && <p className="p-5 text-sm text-muted-foreground">{t("no_releases")}</p>}
    </section>
  </aside>;
}
