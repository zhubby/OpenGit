/**
 * [INPUT]: 组织名称、已选用户名与用户输入的检索片段。
 * [OUTPUT]: 带头像、键盘导航和失败重试的用户名候选框，点击外部控件后再收起，只有明确选中才向表单提交账号。
 * [POS]: 添加组织成员弹窗的检索字段，取消过期请求，编辑文本时清除原选择。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
"use client";

import { Check, Search } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Avatar } from "@/components/pixels";
import { cn } from "@/lib/utils";

function normalizeQuery(text: string) {
  return text.trim().replace(/^@/, "").toLowerCase();
}

export function MemberPicker({ org, selected, onSelect }: {
  org: string;
  selected: string;
  onSelect: (login: string) => void;
}) {
  const t = useTranslations("directory");
  const common = useTranslations("common");
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const mouseDown = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(selected);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [results, setResults] = useState<string[] | "error" | null>(null);
  const [retry, setRetry] = useState(0);
  const query = normalizeQuery(text);
  const searching = open && !selected && !!query;
  const valid = /^[a-z0-9._-]{1,80}$/.test(query) && !query.includes("..");
  const logins = Array.isArray(results) ? results : [];
  const expanded = searching && logins.length > 0;

  useEffect(() => {
    if (!searching || !valid) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const url = "/api/orgs/" + encodeURIComponent(org) + "/members/candidates?q=" + encodeURIComponent(query);
        const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error();
        const values = (await response.json()).data?.logins;
        if (!Array.isArray(values)) throw new Error();
        if (!controller.signal.aborted) setResults(values);
      } catch {
        if (!controller.signal.aborted) setResults("error");
      }
    }, 200);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [org, query, retry, searching, valid]);

  useEffect(() => {
    if (expanded && active >= 0) document.getElementById(id + "-" + active)?.scrollIntoView({ block: "nearest" });
  }, [id, active, expanded]);

  const dismiss = useCallback(() => {
    setOpen(false);
    setActive(-1);
    setResults(null);
  }, []);

  useEffect(() => {
    if (!searching) return;
    // 按下角色按钮时输入框先失焦。等点击命中后再收起候选，避免按钮在按下与松开之间移位。
    // 触摸点击合成的 mousedown 在 pointerup 之后，仍会触发失焦。
    const press = () => { mouseDown.current = true; };
    const release = () => { mouseDown.current = false; };
    function outside(event: MouseEvent) {
      if (!root.current?.contains(event.target as Node)) dismiss();
    }
    document.addEventListener("mousedown", press, true);
    document.addEventListener("mouseup", release, true);
    document.addEventListener("click", outside, true);
    return () => {
      release();
      document.removeEventListener("mousedown", press, true);
      document.removeEventListener("mouseup", release, true);
      document.removeEventListener("click", outside, true);
    };
  }, [searching, dismiss]);

  function choose(login: string) {
    setText(login);
    onSelect(login);
    dismiss();
  }
  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && searching) {
      event.preventDefault();
      dismiss();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      if (logins.length) setActive(event.key === "ArrowDown"
        ? Math.min(active + 1, logins.length - 1) : active < 0 ? logins.length - 1 : Math.max(active - 1, 0));
    } else if (event.key === "Enter" && !selected) {
      event.preventDefault();
      if (expanded && logins[active]) choose(logins[active]);
    }
  }

  return <div ref={root} className="grid min-w-0 grid-cols-1 gap-2"
    onBlur={event => { if (!mouseDown.current && !event.currentTarget.contains(event.relatedTarget)) dismiss(); }}>
    <label htmlFor={id}>{t("login")}</label>
    <div className="flex min-h-11 items-center gap-3 border border-border bg-background px-3 focus-within:border-primary">
      {selected ? <Check size={16} aria-hidden className="shrink-0 text-primary" /> : <Search size={16} aria-hidden className="shrink-0 text-muted-foreground" />}
      <input ref={input} id={id} role="combobox" autoComplete="off" autoCapitalize="none" spellCheck={false}
        className="min-w-0 flex-1 bg-transparent py-3 outline-none" placeholder={t("search_username")} maxLength={81}
        aria-autocomplete="list" aria-expanded={expanded} aria-controls={expanded ? id + "-list" : undefined}
        aria-activedescendant={expanded && active >= 0 ? id + "-" + active : undefined}
        value={text} onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onKeyDown={keyDown}
        onChange={event => {
          const value = event.target.value;
          if (normalizeQuery(value) !== query) setResults(null);
          setText(value);
          onSelect("");
          setActive(-1);
          setOpen(true);
        }} />
    </div>
    {expanded && <ul id={id + "-list"} role="listbox" aria-label={t("login")}
      onMouseDown={event => event.preventDefault()}
      className="panel max-h-[min(13rem,32dvh)] overflow-y-auto overscroll-contain p-1">
      {logins.map((login, index) => <li key={login} id={id + "-" + index} role="option"
        aria-selected={active === index} onClick={() => choose(login)}
        className={cn("flex min-h-11 cursor-pointer items-center gap-3 px-2 py-1.5 hover:bg-muted hover:text-primary [&_svg]:shrink-0",
          active === index && "bg-muted text-primary ring-1 ring-inset ring-primary/40")}>
        <Avatar name={login} /><span className="min-w-0 [overflow-wrap:anywhere]">@{login}</span>
      </li>)}
    </ul>}
    {searching && !expanded && (results === "error"
      ? <div className="flex flex-wrap items-center gap-2 text-xs">
        <span role="alert" className="text-destructive">{t("search_users_failed")}</span>
        {/* WebKit 点击按钮时会先让输入框失焦，保留焦点以免提前收起重试入口。 */}
        <button type="button" className="terminal-link" onMouseDown={event => event.preventDefault()} onClick={() => {
          input.current?.focus();
          setResults(null);
          setRetry(value => value + 1);
        }}>{common("retry")}</button>
      </div>
      : <p role="status" className="text-xs text-muted-foreground">{t(valid && results === null ? "searching_users" : "no_matching_users")}</p>)}
  </div>;
}
