/**
 * [INPUT]: 经授权的项目、列、可见卡片、仓库映射和可写状态。
 * [OUTPUT]: 归属导航、可筛选的响应式看板、分列新增和移动卡片、续页与失败恢复。
 * [POS]: 项目详情交互，已关闭项目和普通组织成员只读。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import { Archive, ChevronRight, Columns3, FolderKanban, LockKeyhole, Plus, Search } from "lucide-react";
import { asFailure, browserWrite, readFailure, type WriteFailure } from "@/lib/api/browser-write";
import { type Card, type Column, type Project, cardSummary, projectsHref } from "@/lib/projects/model";
import { ownerHref, pathPart } from "@/lib/resource-routes";
import { isWorkItemNumber } from "@/lib/work-item-number";
import { Button } from "@/components/ui/button";
import { notify } from "@/components/ui/notify";
import { RequestFailure, useRetrySeconds } from "@/components/ui/request-failure";
import { ProjectCard } from "./project-card";
import { ProjectDialog } from "./project-dialog";

type Props = {
  project: Project; columns: Column[]; items: Card[]; next: string; writable: boolean;
  repositories: { id: string; name: string }[];
};
type Action = { kind: "column" } | { kind: "card"; column: string };
const colors = ["var(--blue)", "var(--amber)", "var(--green)", "var(--retro-purple)"];

export function ProjectBoard({ project, columns: initialColumns, items: initialItems, next, writable, repositories }: Props) {
  const t = useTranslations("directory");
  const [columns, setColumns] = useState(initialColumns);
  const [items, setItems] = useState(initialItems);
  const [after, setAfter] = useState(next);
  const [action, setAction] = useState<Action>();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ kind: "move" | "read"; error: WriteFailure }>();
  const { waiting } = useRetrySeconds(failure?.error.retryAt);
  const blocked = busy || waiting;
  const path = "/api/projects/" + encodeURIComponent(project.id);
  const repoOptions = useId();
  const names = new Map(repositories.map(repo => [repo.id, repo.name]));
  const term = query.trim().toLowerCase();
  const byColumn = new Map<string, Card[]>();
  for (const item of items) {
    if (term && ![item.title, names.get(item.repo), item.number, item.note, ...item.labels]
      .some(value => value?.toLowerCase().includes(term))) continue;
    const group = byColumn.get(item.column) ?? [];
    group.push(item);
    byColumn.set(item.column, group);
  }

  async function add(form: FormData) {
    if (action?.kind === "column") {
      const name = String(form.get("name")).trim();
      if (!name) return t("project_column_required");
      const result = await browserWrite<{ column: Column }>(path + "/columns", "POST", { name });
      setColumns(rows => [...rows, result.column]);
    } else if (action?.kind === "card") {
      const repo = String(form.get("repo")).trim().toLowerCase();
      const parts = repo.split("/");
      const number = String(form.get("number")).trim();
      if (parts.length !== 2 || !parts.every(part => pathPart(part)) || !isWorkItemNumber(number)) return t("project_card_invalid");
      const result = await browserWrite<{ item: Record<string, unknown> }>(path + "/items", "POST", {
        repo, number, column: form.get("column"), note: String(form.get("note")).trim(),
      });
      const item = cardSummary(result.item);
      setItems(rows => [...rows, item]);
      setQuery("");
    }
  }

  async function move(item: Card, column: string) {
    if (blocked || column === item.column) return;
    setBusy(true);
    setFailure(undefined);
    try {
      const result = await browserWrite<{ item: Record<string, unknown> }>(path + "/items/" + item.id, "PATCH", { column });
      const updated = cardSummary(result.item);
      setItems(rows => rows.map(row => row.id === item.id ? updated : row));
      notify.success(t("project_moved", { name: columns.find(col => col.id === column)!.name }));
    } catch (cause) { setFailure({ kind: "move", error: asFailure(cause, true) }); }
    finally { setBusy(false); }
  }

  async function load() {
    if (!after || blocked) return;
    setBusy(true);
    setFailure(undefined);
    try {
      const response = await fetch(path + "/items?limit=200&after=" + after, { cache: "no-store" });
      if (!response.ok) throw await readFailure(response);
      const { data } = await response.json();
      const page: Card[] = data.items.map(cardSummary);
      const cursor = page.at(-1)?.id ?? "";
      if (cursor === after) throw new Error();
      const seen = new Set(items.map(row => row.id));
      setItems(rows => [...rows, ...page.filter(item => !seen.has(item.id))]);
      setAfter(cursor);
    } catch (cause) {
      const error = asFailure(cause);
      if (error.kind === "forbidden") { setItems([]); setAfter(""); }
      setFailure({ kind: "read", error });
    } finally { setBusy(false); }
  }

  return <div className="min-w-0 space-y-5">
    <header>
      <nav className="mb-3 flex flex-wrap items-center gap-2 text-sm text-primary" aria-label={t("project_path")}>
        <Link className="min-w-0 hover:underline [overflow-wrap:anywhere]" href={ownerHref(project.owner)}>{project.owner}</Link>
        <ChevronRight className="text-muted-foreground" size={14} aria-hidden />
        <Link href={projectsHref(project.owner, project.closed)} className="flex items-center gap-2 hover:underline">
          <FolderKanban size={16} aria-hidden />{t("projects_heading")}
        </Link>
      </nav>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1 basis-60">
          <h1 className="font-pixel text-3xl font-semibold sm:text-4xl">{project.name}</h1>
          {project.description && <p className="mt-2 max-w-3xl whitespace-pre-wrap text-sm leading-6 text-muted-foreground">{project.description}</p>}
        </div>
        {writable ? <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={blocked} aria-haspopup="dialog" onClick={() => setAction({ kind: "column" })}>
            <Columns3 aria-hidden />{t("project_column_new")}
          </Button>
          <Button aria-haspopup="dialog" disabled={!columns.length || blocked} onClick={() => setAction({ kind: "card", column: columns[0].id })}>
            <Plus aria-hidden />{t("project_card_new")}
          </Button>
        </div> : <span className="flex items-center gap-2 text-sm text-muted-foreground">
          {project.closed ? <Archive size={16} aria-hidden /> : <LockKeyhole size={16} aria-hidden />}
          {t(project.closed ? "project_closed" : "project_readonly")}
        </span>}
      </div>
    </header>
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
      <div className="flex items-center gap-3 text-sm">
        <span className="section-label"><Columns3 size={16} aria-hidden />{t("project_board")}</span>
        <span className="text-xs text-muted-foreground">{t("project_cards", { count: items.length })}</span>
      </div>
      <label className="flex min-h-10 w-full items-center gap-2 border border-border bg-card px-3 text-muted-foreground focus-within:border-primary sm:w-72">
        <Search size={15} aria-hidden />
        <input type="search" className="min-w-0 flex-1 text-sm text-foreground focus:outline-none" aria-label={t("project_find_card")}
          placeholder={t("project_find_card")} value={query} onChange={event => setQuery(event.target.value)} />
      </label>
    </div>
    {failure && <RequestFailure failure={failure.error} message={failure.kind === "move" ? t("project_move_failed") : undefined}
      onRetry={failure.kind === "read" ? load : undefined} />}
    <div className="grid min-w-0 grid-cols-1 gap-4 md:auto-cols-[minmax(17rem,1fr)] md:grid-flow-col md:grid-cols-none md:overflow-x-auto md:pb-3">
      {columns.map((col, index) => {
        const cards = byColumn.get(col.id) ?? [];
        return <section key={col.id} aria-label={col.name} className="panel flex flex-col">
          <header className="flex min-h-14 items-center gap-2.5 border-b border-border px-4 py-2">
            <span className="size-2.5 shrink-0" style={{ backgroundColor: colors[index % colors.length] }} />
            <h2 className="min-w-0 text-sm font-semibold">{col.name}</h2>
            <span className="border border-border bg-background px-1.5 text-xs leading-5 tabular-nums text-muted-foreground">{cards.length}</span>
            {writable && <button type="button" aria-label={t("project_add_to", { name: col.name })} aria-haspopup="dialog"
              className="ml-auto grid size-9 shrink-0 place-items-center text-muted-foreground hover:bg-muted hover:text-primary"
              disabled={blocked} onClick={() => setAction({ kind: "card", column: col.id })}><Plus size={18} aria-hidden /></button>}
          </header>
          <div className="grid min-w-0 grid-cols-1 gap-3 p-3">
            {cards.map(item => <ProjectCard key={item.id} item={item} repo={names.get(item.repo)} columns={columns}
              canMove={writable && columns.length > 1} busy={blocked} onMove={column => move(item, column)} />)}
            {!cards.length && <p className="border border-dashed border-border px-3 py-8 text-center text-xs leading-5 text-muted-foreground">
              {t(term ? "project_no_cards_match" : "project_empty_column")}
            </p>}
          </div>
        </section>;
      })}
    </div>
    {!columns.length && <p className="panel p-6 text-sm text-muted-foreground">{t("project_no_columns")}</p>}
    {after && <Button variant="outline" disabled={blocked} onClick={load}>{t("project_more_cards")}</Button>}
    {action && <ProjectDialog title={t(action.kind === "card" ? "project_card_new" : "project_column_new")} action={t("project_add")}
      error={t(action.kind === "card" ? "project_card_failed" : "project_column_failed")} onClose={() => setAction(undefined)} onSubmit={add}>
      {action.kind === "column" ? <label>{t("project_column_name")}<input name="name" required maxLength={160} className="og-input" /></label> : <>
        <label>{t("project_repository")}<input name="repo" className="og-input" list={repoOptions} required placeholder={t("project_repo_hint")} /></label>
        <datalist id={repoOptions}>{repositories.map(repo => <option key={repo.id} value={repo.name} />)}</datalist>
        <label>{t("project_number")}<input name="number" className="og-input" inputMode="numeric" maxLength={19} required /></label>
        <label>{t("project_target")}<select name="column" className="og-input" defaultValue={action.column}>
          {columns.map(col => <option key={col.id} value={col.id}>{col.name}</option>)}
        </select></label>
        <label>{t("project_note")}<textarea name="note" className="og-input resize-y" rows={2} /></label>
      </>}
    </ProjectDialog>}
  </div>;
}
