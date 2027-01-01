/**
 * [INPUT]: 项目摘要、列、卡片、当前语言及固定 BFF 写入入口。
 * [OUTPUT]: 双语项目看板、添加列与卡片、移动卡片及错误反馈。
 * [POS]: 跨仓项目详情，保留项目、列与卡片的用户原文。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import Link from "next/link";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { browserWrite } from "@/lib/api/browser-write";

type Project = { id: string; owner: string; name: string; description: string; closed: boolean; version: string };
type Column = { id: string; name: string; position: string };
type Item = { id: string; repo: string; number: string; column: string; note: string; position: string };
const field = "min-h-11 min-w-0 border border-border bg-background px-3 text-sm";
const addButton = "min-h-11 border border-primary px-3 text-xs text-primary";

export function ProjectBoard({ project, initialColumns, initialItems }: { project: Project; initialColumns: Column[]; initialItems: Item[] }) {
  const t = useTranslations("directory");
  const [columns, setColumns] = useState(initialColumns);
  const [items, setItems] = useState(initialItems);
  const [column, setColumn] = useState("");
  const [repo, setRepo] = useState("");
  const [number, setNumber] = useState("");
  const [message, setMessage] = useState("");
  const path = `/api/projects/${encodeURIComponent(project.id)}`;

  async function addColumn(event: React.FormEvent) {
    event.preventDefault();
    setMessage("");
    try {
      const result = await browserWrite<{ column: Column }>(`${path}/columns`, "POST", { name: column });
      setColumns(rows => [...rows, result.column]);
      setColumn("");
    } catch { setMessage(t("project_column_failed")); }
  }

  async function addItem(event: React.FormEvent) {
    event.preventDefault();
    if (!columns[0]) return;
    setMessage("");
    try {
      const result = await browserWrite<{ item: Item }>(`${path}/items`, "POST", { repo, number, column: columns[0].id });
      setItems(rows => [...rows, result.item]);
      setRepo("");
      setNumber("");
    } catch { setMessage(t("project_card_failed")); }
  }

  async function move(item: Item, nextColumn: string) {
    setMessage("");
    try {
      await browserWrite(`${path}/items/${encodeURIComponent(item.id)}`, "PATCH", { column: nextColumn });
      setItems(rows => rows.map(row => row.id === item.id ? { ...row, column: nextColumn } : row));
    } catch { setMessage(t("project_move_failed")); }
  }

  return <div className="space-y-5">
    <header className="panel p-5">
      <p className="text-xs text-muted-foreground">{project.owner}</p>
      <h1 className="mt-1 font-pixel text-4xl font-semibold">{project.name}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{project.description || t("project_no_description")}</p>
    </header>
    <div className="grid gap-4 overflow-x-auto pb-2 lg:grid-cols-3">
      {columns.map(col => {
        const cards = items.filter(item => item.column === col.id);
        return <section key={col.id} className="panel min-w-[18rem] p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-semibold">{col.name}</h2><span className="text-xs text-muted-foreground">{cards.length}</span>
          </div>
          <div className="mt-3 space-y-2">{cards.map(item =>
            <article key={item.id} className="border border-border bg-background p-3 text-sm">
              <Link href={`/${item.repo}/issues/${item.number}`} className="font-semibold hover:text-primary">{item.repo}#{item.number}</Link>
              {item.note && <p className="mt-1 text-xs text-muted-foreground">{item.note}</p>}
              <select value={item.column} onChange={event => void move(item, event.target.value)}
                aria-label={t("project_move", { item: `${item.repo}#${item.number}` })}
                className="mt-3 min-h-9 w-full border border-border bg-background px-2 text-xs">
                {columns.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
              </select>
            </article>)}</div>
        </section>;
      })}
    </div>
    <div className="grid gap-5 lg:grid-cols-2">
      <section className="panel p-5">
        <h2 className="font-semibold">{t("project_column_new")}</h2>
        <form onSubmit={addColumn} aria-label={t("project_column_new")} className="mt-3 flex gap-2">
          <input required value={column} onChange={event => setColumn(event.target.value)}
            aria-label={t("project_column_name")} placeholder={t("project_column_name")} className={`${field} flex-1`} />
          <button className={addButton} type="submit">{t("project_add")}</button>
        </form>
      </section>
      <section className="panel p-5">
        <h2 className="font-semibold">{t("project_card_new")}</h2>
        <form onSubmit={addItem} aria-label={t("project_card_new")} className="mt-3 grid gap-2 sm:grid-cols-[1fr_8rem_auto]">
          <input required value={repo} onChange={event => setRepo(event.target.value)}
            aria-label={t("project_repository")} placeholder={t("project_repo_hint")} className={field} />
          <input required value={number} onChange={event => setNumber(event.target.value)} aria-label={t("project_number")} placeholder="#" className={field} />
          <button className={addButton} type="submit">{t("project_add")}</button>
        </form>
      </section>
    </div>
    {message && <p role="status" className="text-xs text-muted-foreground">{message}</p>}
  </div>;
}
