/**
 * [INPUT]: 所有者、开放状态、首屏和十进制续页游标。
 * [OUTPUT]: 按范围切换状态、筛选已加载项目、查看最近更新时间和局部重试。
 * [POS]: 项目目录读取，空页结束，权限失效清空受保护数据。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import Link from "next/link";
import { Archive, ChevronRight, Clock3, FolderKanban, LayoutDashboard, Search } from "lucide-react";
import { RelativeTime } from "@/components/localized-data";
import { boardHref, projectsHref, type Project, type ProjectScope } from "@/lib/projects/model";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { asFailure, readFailure, type WriteFailure } from "@/lib/api/browser-write";
import { projectCounter } from "@/lib/opengit/contracts";
import { RequestFailure } from "@/components/ui/request-failure";
import { Button } from "@/components/ui/button";

type Page = { projects: Project[]; next: string };

export function ProjectList({ initial, next, owner, closed }: ProjectScope & { initial: Project[]; next: string }) {
  const t = useTranslations("directory");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState<Page>({ projects: initial, next });
  const [failure, setFailure] = useState<WriteFailure>();
  const [pending, setPending] = useState(false);
  const busy = useRef(false);

  async function load() {
    if (busy.current || (failure?.retryAt ?? 0) > Date.now()) return;
    busy.current = true;
    setPending(true);
    const after = failure?.resyncRequired ? "0" : page.next;
    try {
      const params = new URLSearchParams({ after, limit: "50" });
      if (owner) params.set("owner", owner);
      if (closed) params.set("closed", "1");
      const response = await fetch(`/api/projects?${params}`, { cache: "no-store" });
      if (!response.ok) throw await readFailure(response);
      const { data } = await response.json() as { data: Page };
      const cursor = projectCounter(data.next);
      if (!Array.isArray(data.projects) || (data.projects.length ? BigInt(cursor) <= BigInt(after) : cursor !== "0")) throw new Error();
      if (data.projects.some(row => (owner && row.owner !== owner) || row.closed !== closed)) throw new Error();
      setPage({ projects: after === "0" ? data.projects : [...page.projects, ...data.projects], next: cursor });
      setFailure(undefined);
    } catch (cause) {
      const failure = asFailure(cause);
      if (failure.kind === "forbidden") setPage({ projects: [], next: "0" });
      setFailure(failure);
    } finally { busy.current = false; setPending(false); }
  }

  const term = query.trim().toLowerCase();
  const matches = page.projects.filter(row => [row.owner, row.name, row.description].some(value => value.toLowerCase().includes(term)));

  return <section aria-label={t("projects_heading")} aria-busy={pending} className="panel">
    <div className="panel-heading">
      <nav className="flex gap-4" aria-label={t("project_status")}>
        {[false, true].map(value => {
          const Icon = value ? Archive : LayoutDashboard;
          return <Link key={String(value)} href={projectsHref(owner, value)} aria-current={closed === value ? "page" : undefined}
            className="inline-flex min-h-10 items-center gap-2 border-b-2 border-transparent text-sm text-muted-foreground transition-colors hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:text-primary">
            <Icon size={16} aria-hidden />{t(value ? "project_closed" : "project_open")}
          </Link>;
        })}
      </nav>
      <label className="flex min-h-10 w-full min-w-0 items-center gap-2 border border-border bg-background px-3 text-muted-foreground focus-within:border-primary sm:w-72">
        <Search size={15} aria-hidden />
        <input type="search" className="min-w-0 flex-1 text-sm text-foreground focus:outline-none" value={query}
          onChange={event => setQuery(event.target.value)} placeholder={t("project_filter")} aria-label={t("project_filter")} />
      </label>
    </div>
    <ul className="divide-y divide-border">
      {matches.map(row => <li key={row.id}>
        <Link href={boardHref(row.id)} prefetch={false}
          className="group grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-4 py-5 transition-colors hover:bg-muted sm:grid-cols-[auto_minmax(0,1fr)_auto_auto] sm:gap-x-5 sm:px-5">
          <span className="border border-border bg-background p-2 text-primary group-hover:border-primary/50 sm:p-3">
            <FolderKanban size={20} aria-hidden />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-2">
              {!owner && <span className="min-w-0 text-sm text-muted-foreground [overflow-wrap:anywhere]">{row.owner} /</span>}
              <h2 className="min-w-0 text-lg font-semibold group-hover:text-primary">{row.name}</h2>
            </div>
            {row.description && <p className="mt-1 line-clamp-2 text-sm leading-6 text-muted-foreground">{row.description}</p>}
          </div>
          <span className="col-start-2 row-start-2 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground sm:col-start-auto sm:row-start-auto">
            <Clock3 size={13} aria-hidden />{t("updated")} <RelativeTime value={row.updated} />
          </span>
          <ChevronRight aria-hidden size={18} className="col-start-3 row-start-1 text-muted-foreground transition-transform group-hover:text-primary motion-safe:group-hover:translate-x-1 sm:col-start-auto sm:row-start-auto" />
        </Link>
      </li>)}
    </ul>
    {!matches.length && !failure && <div role="status" className="grid justify-items-center gap-3 px-4 py-12 text-center text-sm text-muted-foreground">
      <FolderKanban aria-hidden size={32} strokeWidth={1.5} />
      <p>{t(term ? "projects_no_match" : closed ? "projects_no_closed" : "projects_empty")}</p>
    </div>}
    {(failure || page.next !== "0") && <div className="border-t border-border p-4 text-center">
      {failure ? <RequestFailure failure={failure} onRetry={pending ? undefined : load} /> :
        <Button disabled={pending} variant="outline" onClick={load}>{t(pending ? "projects_loading" : "projects_more")}</Button>}
    </div>}
  </section>;
}
