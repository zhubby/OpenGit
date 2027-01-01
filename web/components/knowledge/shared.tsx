/**
 * [INPUT]: 仓库协作页面的标题、权限、检索条件和同源读写操作。
 * [OUTPUT]: 统一目录工具栏、加载与空态、确认框、请求状态与双语错误回显。
 * [POS]: Wiki 和讨论区共用的客户端控件，失败不自动重放写请求。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import { useEffect, useId, useRef, useState, useTransition, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, LockKeyhole, Plus, Search, SearchX, X, type LucideIcon } from "lucide-react";
import { asFailure, type WriteFailure } from "@/lib/api/browser-write";
import type { Access } from "@/lib/knowledge";
import { Button } from "@/components/ui/button";
import { RequestFailure, useRetrySeconds } from "@/components/ui/request-failure";
import { PixelIcon } from "@/components/pixel-icons";

export function useOperation() {
  const [failure, setFailure] = useState<WriteFailure>();
  const [pending, startTransition] = useTransition();
  const { waiting } = useRetrySeconds(failure?.retryAt);
  const disabled = pending || waiting || !!failure?.uncertain;
  function run(operation: () => Promise<void>) {
    if (disabled) return;
    setFailure(undefined);
    startTransition(async () => {
      try { await operation(); }
      catch (error) { setFailure(asFailure(error)); }
    });
  }
  return { pending, disabled, run, failure, clear: () => setFailure(undefined) };
}

type Batch<T> = { rows: T[]; next: string; snapshot?: string };

// 续页复用上次成功的筛选条件和快照。输入框中尚未提交的内容不影响当前结果。
export function useDirectory<T, F extends { q: string }>(initial: Batch<T>, defaults: F,
  load: (filters: F, after: string, snapshot?: string) => Promise<Batch<T>>) {
  const operation = useOperation();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState(defaults);
  const [pendingFilters, setPendingFilters] = useState<F>();
  const [batch, setBatch] = useState(initial);
  function apply(changes: Partial<F> = {}) {
    const target = { ...filters, q: query, ...changes };
    if (operation.disabled) return;
    setPendingFilters(target);
    operation.run(async () => {
      try {
        const result = await load(target, "0");
        setFilters(target);
        setQuery(target.q);
        setBatch(result);
      } finally { setPendingFilters(undefined); }
    });
  }
  function more() {
    operation.run(async () => {
      const next = await load(filters, batch.next, batch.snapshot);
      setBatch({ ...next, rows: [...batch.rows, ...next.rows] });
    });
  }
  return { ...operation, ...batch, filters: pendingFilters ?? filters, apply, more, query, setQuery, reset: () => apply(defaults) };
}

export function DirectoryHeader({ kind, access, creating, onCreate }: {
  kind: "wiki" | "forum"; access: Access; creating: boolean; onCreate?: () => void;
}) {
  const t = useTranslations("knowledge");
  const repo = useTranslations("repository");
  return <header className="flex flex-wrap items-center justify-between gap-3">
    <h1 className="flex items-center gap-3 font-pixel text-3xl font-semibold">
      <PixelIcon name={kind} size={28} />{repo(kind)}
    </h1>
    {!creating && (onCreate ? <Button onClick={onCreate}><Plus aria-hidden />{t(kind === "wiki" ? "newPage" : "newTopic")}</Button>
       : <ReadOnly access={access} />)}
  </header>;
}

export function ReadOnly({ access }: { access: Access }) {
  const t = useTranslations("knowledge");
  return <span className="inline-flex items-center gap-2 text-xs text-muted-foreground">
    <LockKeyhole size={14} aria-hidden />{t(access.demo ? "demo" : access.archived ? "archived" : "readOnly")}
  </span>;
}

export function DirectorySearch({ label, query, onChange, onSearch, disabled, children }: {
  label: string; query: string; onChange: (q: string) => void; onSearch: () => void;
  disabled: boolean; children: ReactNode;
}) {
  const t = useTranslations("knowledge");
  return <form role="search" aria-label={label} onSubmit={event => { event.preventDefault(); onSearch(); }}
    className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center">
    <div className="flex min-w-0 flex-1 items-stretch gap-2">
      <input type="search" className="og-input flex-1" disabled={disabled} placeholder={label}
        value={query} onChange={event => onChange(event.target.value)} aria-label={label} />
      <Button type="submit" variant="outline" className="h-11" disabled={disabled} aria-label={t("search")}>
        <Search aria-hidden /><span className="hidden md:inline">{t("search")}</span>
      </Button>
    </div>
    {children}
  </form>;
}

export function EmptyList({ icon: Icon, heading, description, filtered, reset, pending }: {
  icon: LucideIcon; heading: string; description: string; filtered: boolean; reset: () => void; pending: boolean;
}) {
  const t = useTranslations("knowledge");
  const common = useTranslations("common");
  if (pending) return <p role="status" className="px-5 py-14 text-center text-sm text-muted-foreground">{common("loading")}</p>;
  const Glyph = filtered ? SearchX : Icon;
  return <div className="flex flex-col items-center gap-3 px-5 py-14 text-center">
    <Glyph className="size-9 text-muted-foreground" strokeWidth={1.5} aria-hidden />
    <h2 className="font-semibold">{filtered ? t("noResults") : heading}</h2>
    {filtered ? <Button variant="outline" size="sm" onClick={reset}>{t("reset")}</Button>
      : <p className="max-w-md text-sm leading-6 text-muted-foreground">{description}</p>}
  </div>;
}

export function More({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  const t = useTranslations("knowledge");
  return <div className="flex justify-center border-t border-border p-2">
    <Button size="sm" variant="ghost" disabled={disabled} onClick={onClick}><ChevronDown aria-hidden />{t("more")}</Button>
  </div>;
}

export function Confirm({ title, detail, action, onCancel, operation, destructive = false }: {
  title: string; detail: string; action: () => void; onCancel: () => void;
  operation: ReturnType<typeof useOperation>; destructive?: boolean;
}) {
  const t = useTranslations("knowledge");
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const element = ref.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog ref={ref} aria-labelledby={id} aria-describedby={id + "-detail"}
    onCancel={event => { event.preventDefault(); if (!operation.pending) onCancel(); }}
    className="panel m-auto w-[min(26rem,calc(100%-2rem))] text-foreground shadow-2xl backdrop:bg-black/70">
    <div className="panel-heading">
      <h2 id={id} className="font-semibold">{title}</h2>
      <Button size="sm" variant="ghost" disabled={operation.pending} aria-label={t("dismiss")} onClick={onCancel}><X aria-hidden /></Button>
    </div>
    <div className="space-y-4 p-5">
      <p id={id + "-detail"} className="text-sm leading-6 text-muted-foreground">{detail}</p>
      {operation.failure && <RequestFailure failure={operation.failure} />}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" disabled={operation.pending} onClick={onCancel}>{t("cancel")}</Button>
        <Button variant={destructive ? "destructive" : "default"} disabled={operation.disabled} onClick={action}>{title}</Button>
      </div>
    </div>
  </dialog>;
}
