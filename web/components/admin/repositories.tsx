/**
 * [INPUT]: 管理员专用仓库目录、普通读取权限、筛选状态和分页链接。
 * [OUTPUT]: 双语仓库检索、可见性与状态、按权限生成的仓库入口和操作弹窗。
 * [POS]: Admin 仓库管理页，演示模式只读，变更成功后重新读取当前列表。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { Archive, BookMarked, GitBranch, Globe, LockKeyhole, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import type { AdminRepository, RepositoryQuery } from "@/lib/admin/repositories";
import { repositoryHref } from "@/lib/resource-routes";
import { AdminNavigation } from "./navigation";
import { AdminPagination, type AdminPaginationProps } from "./pagination";
import { RepositoryDialog, type RepositoryAction } from "./repository-dialog";

type Props = { repositories: AdminRepository[]; filters: RepositoryQuery; demo: boolean; pagination: AdminPaginationProps };

export function AdminRepositoriesView({ repositories, filters, demo, pagination }: Props) {
  const t = useTranslations("admin");
  const r = useTranslations("admin.repositoryManagement");
  const router = useRouter();
  const [action, setAction] = useState<RepositoryAction>();
  const [refreshing, startTransition] = useTransition();
  const [state, setState] = useState(filters.state);
  const disabled = demo || refreshing;

  function saved() {
    const previous = pagination.previousHref;
    const removed = action && (action.kind === "delete" || action.kind === "restore" ||
      (action.kind === "archive" && filters.state === "active") || (action.kind === "unarchive" && filters.state === "archived"));
    setAction(undefined);
    startTransition(() => {
      if (removed && previous && repositories.length === 1 && !pagination.nextHref) router.replace(previous, { scroll: false });
      else router.refresh();
    });
  }

  function control(repo: AdminRepository, kind: Exclude<RepositoryAction["kind"], "create">) {
    return <button type="button" aria-haspopup="dialog" disabled={disabled} onClick={() => setAction({ kind, repo })}
      className={"min-h-10 px-2 hover:bg-muted hover:underline disabled:opacity-50 md:min-h-9 " +
        (kind === "delete" ? "text-destructive" : "hover:text-primary")}>{r(kind)}</button>;
  }

  return <>
    <AdminNavigation active="repositories" />
    <header className="mb-4 flex flex-wrap items-center justify-between gap-2">
      <h1 className="font-pixel text-2xl font-semibold">{t("repositoriesTitle")}</h1>
      <Button size="sm" aria-haspopup="dialog" disabled={disabled} onClick={() => setAction({ kind: "create" })}>
        <Plus aria-hidden />{r("create")}
      </Button>
    </header>
    <form method="get" role="search" aria-label={t("repositoriesTitle")}
      className="mb-4 grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_10rem_10rem_auto]">
      <input className="og-input h-11" name="q" type="search" aria-label={r("search")} placeholder={r("search")}
        defaultValue={filters.query} maxLength={200} />
      <input className="og-input h-11" name="owner" aria-label={t("owner")} placeholder={t("owner")}
        defaultValue={filters.owner} maxLength={80} autoCapitalize="none" />
      <Select compact name="state" label={r("state")} value={state} onChange={setState} options={[
        { value: "", label: r("all") }, { value: "active", label: r("active") },
        { value: "archived", label: r("archived") }, { value: "deleted", label: r("deleted") },
      ]} />
      {filters.limit !== 20 && <input type="hidden" name="limit" value={filters.limit} />}
      <Button type="submit" variant="outline" className="h-11">{t("search")}</Button>
    </form>
    <section aria-label={t("repositoriesTitle")} aria-busy={refreshing} className="divide-y divide-border border-y border-border text-xs">
      {repositories.map(repo => {
        const path = repo.owner + "/" + repo.name;
        const deleted = repo.deleted !== "0";
        const Icon = deleted ? Trash2 : repo.archived ? Archive : BookMarked;
        const label = <><span className="font-normal text-muted-foreground">{repo.owner}/</span>{repo.name}</>;
        return <article key={repo.id} aria-label={path}
          className="grid min-w-0 items-center gap-x-5 gap-y-2 px-3 py-3 hover:bg-muted/20 md:grid-cols-[minmax(0,1fr)_10rem_13rem]">
          <div className="flex min-w-0 items-start gap-2.5">
            <Icon size={17} aria-hidden className="mt-0.5 shrink-0 text-muted-foreground" />
            <div className="min-w-0">
              <h2 className="break-all text-sm font-semibold">
                {repo.canRead ? <a className="terminal-link" href={repositoryHref(repo.owner, repo.name)}>{label}</a> : label}
              </h2>
              <p className="mt-1 line-clamp-2 break-words text-muted-foreground [overflow-wrap:anywhere]">{repo.description || t("noDescription")}</p>
            </div>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              {repo.public ? <Globe size={13} aria-hidden /> : <LockKeyhole size={13} aria-hidden />}{r(repo.public ? "public" : "private")}
            </span>
            <span className={deleted || repo.archived ? "text-[var(--amber)]" : "text-primary"}>{r(deleted ? "deleted" : repo.archived ? "archived" : "active")}</span>
            <span className="inline-flex min-w-0 items-center gap-1 text-muted-foreground md:w-full">
              <GitBranch size={13} className="shrink-0" aria-hidden /><bdi className="truncate" title={repo.branch}>{repo.branch}</bdi>
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-1">
            {deleted ? control(repo, "restore") : <>
              {!repo.archived && control(repo, "edit")}
              {control(repo, repo.archived ? "unarchive" : "archive")}
              {control(repo, "delete")}
            </>}
          </div>
        </article>;
      })}
      {!repositories.length && <p className="p-5 text-center text-muted-foreground">{r("empty")}</p>}
    </section>
    <AdminPagination {...pagination} />
    {action && <RepositoryDialog action={action} defaultOwner={filters.owner} onClose={() => setAction(undefined)} onSaved={saved} />}
  </>;
}
