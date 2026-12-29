/**
 * [INPUT]: 议题当前值、仓库标签与里程碑候选项或按权限查询的指派人接口。
 * [OUTPUT]: 支持搜索、多选、移除与键盘导航的下拉菜单，单选里程碑可留空。
 * [POS]: 新建与编辑议题共享，按需分页加载指派人，关闭菜单或切换查询时取消旧请求。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { Check, ChevronDown, Search, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Avatar } from "@/components/account/avatar";
import { labelColor } from "@/lib/issues/labels";
import { cn } from "@/lib/utils";

type Option = { value: string; color?: string; description?: string };
type Props = {
  label: string;
  placeholder: string;
  selected: string[];
  options?: Option[];
  peopleUrl?: string;
  onChange: (values: string[]) => void;
  disabled?: boolean;
  max: number;
  single?: boolean;
  action?: ReactNode;
};

function Marker({ person, color }: { person?: string; color?: string }) {
  if (person) return <span className="shrink-0 [&_svg]:size-5"><Avatar name={person} /></span>;
  const hex = labelColor(color);
  return hex && <span aria-hidden className="size-3 shrink-0 rounded-full border border-white/20" style={{ backgroundColor: "#" + hex }} />;
}

export function IssueSelect({ action, disabled, ...props }: Props) {
  const { label, placeholder, selected, onChange, single, options, peopleUrl } = props;
  const t = useTranslations("issues");
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [position, setPosition] = useState<"above" | "below" | null>(null);
  const open = !!position && !disabled;

  useEffect(() => {
    if (!open) return;
    function dismiss(event: Event) {
      if (!root.current?.contains(event.target as Node)) setPosition(null);
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [open]);

  function show() {
    const bounds = trigger.current!.getBoundingClientRect();
    const below = window.innerHeight - bounds.bottom;
    setPosition(below < 320 && bounds.top > below ? "above" : "below");
  }
  function close() {
    setPosition(null);
    trigger.current?.focus({ preventScroll: true });
  }

  return <div className="grid min-w-0 grid-cols-1 gap-2 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-1">
      <label htmlFor={id}>{label}</label>
      {action}
    </div>
    <div className="relative min-w-0" ref={root}>
      <button type="button" ref={trigger} id={id} role="combobox" disabled={disabled} aria-label={label}
        aria-expanded={open} aria-controls={open ? id + "-list" : undefined} aria-haspopup="listbox"
        onClick={() => open ? close() : show()}
        onKeyDown={event => {
          if (event.key === "ArrowUp" || event.key === "ArrowDown") { event.preventDefault(); show(); }
          if (event.key === "Escape" && open) { event.preventDefault(); close(); }
        }}
        className="flex min-h-11 w-full min-w-0 items-center gap-2 border border-border bg-background px-3 py-2 text-left hover:border-primary aria-expanded:border-primary disabled:opacity-60">
        <span className={cn("min-w-0 flex-1 [overflow-wrap:anywhere]", !selected.length && "text-muted-foreground")}>
          {!selected.length ? placeholder : single ? selected[0] : t("picker_selected", { count: selected.length })}
        </span>
        <ChevronDown aria-hidden className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180 text-primary")} />
      </button>
      {open && <PickerMenu {...props} id={id + "-list"} above={position === "above"} close={close} />}
    </div>
    {!single && selected.length > 0 && <div className="flex min-w-0 flex-wrap gap-1.5">
      {selected.map(value => <button type="button" key={value} disabled={disabled} aria-label={t("picker_remove", { value })}
        onClick={() => { onChange(selected.filter(item => item !== value)); close(); }}
        className="flex min-h-8 min-w-0 max-w-full items-center gap-1.5 border border-border bg-muted px-2 py-1 text-left text-xs hover:border-primary disabled:opacity-60">
        <Marker person={peopleUrl ? value : undefined} color={options?.find(item => item.value === value)?.color} />
        <bdi className="min-w-0 [overflow-wrap:anywhere]">{peopleUrl && "@"}{value}</bdi>
        <X aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      </button>)}
    </div>}
  </div>;
}

type MenuProps = Props & { id: string; above: boolean; close: () => void };
type PeoplePage = { logins: string[]; nextAfter: string };

function PickerMenu({ id, above, close, label, single, placeholder, options = [], peopleUrl, max, selected, onChange }: MenuProps) {
  const t = useTranslations("issues");
  const search = useRef<HTMLInputElement>(null);
  const [active, setActive] = useState(0);
  const [request, setRequest] = useState({ query: "", after: "" });
  const [people, setPeople] = useState<PeoplePage>({ logins: [], nextAfter: "" });
  const [status, setStatus] = useState<"loading" | "failed" | "ready">(peopleUrl ? "loading" : "ready");
  const query = request.query.trim().toLowerCase();
  const limit = !single && selected.length >= max;
  const items: Option[] = peopleUrl
    ? people.logins.map(value => ({ value }))
    : options.filter(option => !query || [option.value, option.description].some(text => text?.toLowerCase().includes(query)));
  if (single && !query) items.unshift({ value: "" });
  const current = items[active] ? id + "-" + active : undefined;

  useEffect(() => { search.current?.focus(); }, []);
  useEffect(() => {
    if (current) document.getElementById(current)?.scrollIntoView({ block: "nearest" });
  }, [current, query]);

  useEffect(() => {
    if (!peopleUrl) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const params = new URLSearchParams();
        if (query) params.set("query", query);
        if (request.after) params.set("after", request.after);
        const response = await fetch(peopleUrl + "?" + params, { signal, cache: "no-store" });
        if (!response.ok) throw new Error();
        const { data }: { data: PeoplePage } = await response.json();
        if (!Array.isArray(data?.logins)) throw new Error();
        if (signal.aborted) return;
        setPeople(previous => ({
          logins: request.after ? [...new Set([...previous.logins, ...data.logins])] : data.logins,
          nextAfter: data.nextAfter,
        }));
        setStatus("ready");
      } catch {
        if (!signal.aborted) setStatus("failed");
      }
    }
    const timer = window.setTimeout(load, query && !request.after ? 200 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [peopleUrl, query, request]);

  function choose(value: string) {
    if (single) { onChange(value ? [value] : []); close(); }
    else if (selected.includes(value)) onChange(selected.filter(item => item !== value));
    else if (!limit) onChange([...selected, value]);
  }
  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    switch (event.key) {
      case "ArrowDown": setActive(Math.max(0, Math.min(items.length - 1, active + 1))); break;
      case "ArrowUp": setActive(Math.max(0, active - 1)); break;
      case "Enter": if (items[active]) choose(items[active].value); break;
      default: return;
    }
    event.preventDefault();
  }
  function loadPage(after: string) {
    search.current?.focus({ preventScroll: true });
    if (status === "ready") setActive(items.length);
    setStatus("loading");
    setRequest({ query: request.query, after });
  }

  return <div className={cn("panel absolute inset-x-0 z-40 flex max-h-[min(20rem,50dvh)] flex-col shadow-2xl",
    above ? "bottom-full mb-1" : "top-full mt-1")}
    onKeyDown={event => {
      if (event.key === "Escape" && !event.nativeEvent.isComposing) {
        event.preventDefault(); event.stopPropagation(); close();
      }
    }}>
    <div className="flex min-h-11 items-center gap-2 border-b border-border px-3 focus-within:border-primary">
      <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <input type="search" ref={search} aria-label={t("picker_search", { label })} placeholder={t("picker_search", { label })}
        autoComplete="off" spellCheck={false} maxLength={peopleUrl ? 80 : undefined} value={request.query}
        aria-controls={id} aria-activedescendant={current} onKeyDown={navigate}
        onChange={event => {
          setActive(0);
          setRequest({ query: event.target.value, after: "" });
          if (peopleUrl) { setPeople({ logins: [], nextAfter: "" }); setStatus("loading"); }
        }}
        className="h-10 min-w-0 flex-1 bg-transparent text-base focus:outline-none sm:text-sm" />
    </div>
    <ul role="listbox" id={id} aria-label={label} aria-multiselectable={!single} aria-busy={status === "loading"}
      onMouseDown={event => event.preventDefault()} className="min-h-0 overflow-y-auto overscroll-contain p-1">
      {items.map(({ value, description, color }, index) => {
        const checked = value ? selected.includes(value) : !selected.length;
        const disabled = limit && !checked;
        return <li key={value} id={id + "-" + index} role="option" aria-label={value || placeholder}
          aria-selected={checked} aria-disabled={disabled} onClick={() => choose(value)}
          className={cn("flex min-h-11 items-center gap-2 px-2 py-2 aria-selected:text-primary",
            disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer hover:bg-muted hover:text-primary",
            index === active && "bg-muted ring-1 ring-inset ring-primary/40")}>
          <Marker person={peopleUrl ? value : undefined} color={color} />
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <bdi>{peopleUrl && "@"}{value || placeholder}</bdi>
            {description && <span className="mt-0.5 line-clamp-2 text-xs leading-5 text-muted-foreground">{description}</span>}
          </span>
          {checked && <Check aria-hidden className="size-4 shrink-0 text-primary" />}
        </li>;
      })}
    </ul>
    {limit && <p role="status" className="px-3 py-2 text-xs text-muted-foreground">{t("picker_limit", { max })}</p>}
    {status === "ready" && !items.length && <p role="status" className="px-3 pb-3 text-muted-foreground">{t(query ? "picker_no_matches" : "picker_empty")}</p>}
    {status === "loading" && <p role="status" className="px-3 py-2 text-muted-foreground">{t("picker_loading")}</p>}
    {status === "failed" && <p role="alert" className="px-3 py-2 text-destructive">{t("picker_failed")}</p>}
    {(status === "failed" || (status === "ready" && people.nextAfter)) &&
      <button type="button" className="min-h-11 border-t border-border px-3 text-primary hover:bg-muted"
        onClick={() => loadPage(status === "failed" ? request.after : people.nextAfter)}>
        {t(status === "failed" ? "picker_retry" : "picker_more")}
      </button>}
  </div>;
}
