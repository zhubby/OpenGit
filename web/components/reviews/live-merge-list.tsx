/**
 * [INPUT]: 当前仓库真实 MR 首屏与浏览器筛选及创建操作。
 * [OUTPUT]: 分页列表、普通和跨 Fork MR 创建，成功跳转至详情短地址，失败保留输入。
 * [POS]: 真实 MR 列表闭环，与只读 fixture 组件隔离。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { repositoryPath } from "@/lib/resource-routes";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type FormEvent, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { DisplayTime } from "@/components/localized-data";
import type { LiveMergeItem } from "@/lib/reviews-live/projection";
import { failureKey, mergeFetch } from "@/lib/reviews-live/browser";
const fieldClass = "w-full border border-border bg-background p-2 text-sm";
export function LiveMergeList({ repo, initial }: { repo: string; initial: LiveMergeItem[] }) {
  const t = useTranslations("reviews"); const router = useRouter(); const base = `/api/repos/${repo.split("/").map(encodeURIComponent).join("/")}/pulls`;
  const [items, setItems] = useState(initial); const [state, setState] = useState(""); const [after, setAfter] = useState(initial.at(-1)?.number ?? "0"); const [more, setMore] = useState(initial.length === 50);
  const [showCreate, setShowCreate] = useState(false); const [pending, setPending] = useState(false); const [error, setError] = useState(""); const lock = useRef(false);
  async function load(nextState: string, append: boolean) {
    if (lock.current) return; lock.current = true; setPending(true); setError("");
    try { const page = await mergeFetch<{ items: LiveMergeItem[] }>(`${base}?${new URLSearchParams({ limit: "50", after: append ? after : "0", state: nextState })}`); setItems(previous => append ? [...previous, ...page.items.filter(item => !previous.some(old => old.number === item.number))] : page.items); setAfter(page.items.at(-1)?.number ?? after); setMore(page.items.length === 50); setState(nextState); } catch (cause) { setError(t(failureKey(cause))); } finally { lock.current = false; setPending(false); }
  }
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (lock.current) return; lock.current = true; setPending(true); setError(""); const form = new FormData(event.currentTarget);
    try { const source = String(form.get("source") ?? "").trim(); const result = await mergeFetch<{ item: LiveMergeItem }>(base, "POST", { title: form.get("title"), body: form.get("body"), head: form.get("head"), base: form.get("base"), draft: form.has("draft"), ...(source ? { source } : {}) }); router.push(`${repositoryPath(repo)}/pulls/${result.item.number}`); } catch (cause) { setError(t(failureKey(cause))); } finally { lock.current = false; setPending(false); }
  }
  return <section className="panel" aria-label={t("merge_requests")}>
    <div className="panel-heading flex-wrap"><label className="text-xs">{t("filter_merge_requests")} <select aria-label={t("filter_merge_requests")} disabled={pending} className={fieldClass} value={state} onChange={event => void load(event.target.value, false)}><option value="">{t("All")}</option><option value="open">{t("Open")}</option><option value="merged">{t("Merged")}</option><option value="closed">{t("Closed")}</option></select></label><Button onClick={() => setShowCreate(value => !value)}>{t("new_mr")}</Button></div>
    {showCreate && <form onSubmit={create} className="grid gap-3 border-b border-border p-4" aria-label={t("new_mr")}>
      {(["title", "head", "base", "source"] as const).map(name => <label key={name} className="grid gap-1 text-xs">{t(`field_${name}`)}<input name={name} required={name !== "source"} maxLength={name === "title" ? 500 : 255} className={fieldClass} defaultValue={name === "base" ? "main" : ""} /></label>)}
      <label className="grid gap-1 text-xs">{t("field_body")}<textarea name="body" rows={4} maxLength={6000} className={fieldClass} /></label><label className="flex items-center gap-2 text-xs"><input type="checkbox" name="draft" />{t("draft")}</label><p className="text-xs text-muted-foreground">{t("create_no_retry")}</p><Button type="submit" disabled={pending}>{pending ? t("saving") : t("create_mr")}</Button>
    </form>}
    {error && <p role="alert" className="p-4 text-sm text-destructive">{error}</p>}
    {!items.length && <p className="p-5 text-sm text-muted-foreground">{t("no_matching_merge_requests")}</p>}
    {items.map(item => <Link key={item.number} href={`${repositoryPath(repo)}/pulls/${item.number}`} className="block border-b border-border p-5 text-sm hover:bg-muted"><strong>!{item.number} {item.title}</strong><span className="mt-2 block break-all text-xs text-muted-foreground">{item.author} · {item.head} → {item.base} · {t(["open", "merged", "closed"].includes(item.state) ? item.state.toUpperCase() : "OPEN")} {item.draft && t("draft")} · <DisplayTime value={item.updated} /></span></Link>)}
    {more && <div className="p-4"><Button disabled={pending} onClick={() => void load(state, true)}>{t("load_more")}</Button></div>}
  </section>;
}
