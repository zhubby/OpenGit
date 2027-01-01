/**
 * [INPUT]: 表单字段、辅助说明关联、当前值和带可选图标的单选列表。
 * [OUTPUT]: 与单行输入框同高的主题下拉菜单、键盘导航与可提交的表单值，支持多行选项、弹窗和紧凑工具栏。
 * [POS]: 共享选择器。焦点保留在组合框，以 aria-activedescendant 标记浏览项。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

type Option<T> = { value: T; label: string; icon?: ReactNode };

export function Select<T extends string>({ name, label, options, value, onChange, disabled, compact, inline, describedBy }: {
  name?: string;
  label: string;
  options: Option<T>[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  compact?: boolean;
  inline?: boolean;
  describedBy?: string;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [active, setActive] = useState<number | null>(null);
  const [above, setAbove] = useState(false);
  const selected = options.findIndex(option => option.value === value);
  const current = options[selected];
  const open = active !== null && !disabled && !!options[active];

  useEffect(() => {
    if (!open) return;
    function dismiss(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setActive(null);
    }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);

  useEffect(() => {
    if (open) document.getElementById(id + "-" + active)?.scrollIntoView({ block: "nearest" });
  }, [active, id, open]);

  function show(index = Math.max(0, selected)) {
    if (!inline) {
      const bounds = trigger.current!.getBoundingClientRect();
      const below = window.innerHeight - bounds.bottom;
      setAbove(below < Math.min(288, options.length * 48 + 16) && bounds.top > below);
    }
    setActive(index);
  }
  function choose(index: number) {
    if (index !== selected) onChange(options[index].value);
    setActive(null);
    trigger.current?.focus({ preventScroll: true });
  }
  function keyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const last = options.length - 1;
    switch (event.key) {
      case "ArrowDown": case "ArrowUp":
        if (active === null) show();
        else setActive(Math.max(0, Math.min(last, active + (event.key === "ArrowDown" ? 1 : -1))));
        break;
      case "Home": show(0); break;
      case "End": show(last); break;
      case "Enter": case " ":
        if (active === null) show();
        else choose(active);
        break;
      case "Escape":
        if (!open) return;
        setActive(null);
        break;
      default: return;
    }
    event.preventDefault();
  }

  return <div ref={root} className="grid min-w-0 gap-2">
    <label id={id + "-label"} htmlFor={id} className={compact ? "sr-only" : undefined}>{label}</label>
    {name && <input type="hidden" name={name} value={current?.value ?? ""} disabled={disabled} />}
    <div className="relative min-w-0">
      <button ref={trigger} id={id} type="button" role="combobox" disabled={disabled || !options.length}
        aria-labelledby={id + "-label"} aria-describedby={describedBy} aria-expanded={open} aria-controls={open ? id + "-list" : undefined}
        aria-activedescendant={open ? id + "-" + active : undefined} aria-haspopup="listbox"
        onClick={() => open ? setActive(null) : show()} onKeyDown={keyDown} onBlur={() => setActive(null)}
        className={cn("flex min-h-11 w-full min-w-0 items-center gap-2.5 border border-border px-3 text-left hover:border-primary aria-expanded:border-primary disabled:opacity-60",
          compact ? "bg-card py-2 text-[13px]" : "bg-background py-2.5 text-sm")}>
        {current?.icon}
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{current?.label}</span>
        <ChevronDown aria-hidden className={cn("size-4 text-muted-foreground transition-transform", open && "rotate-180 text-primary")} />
      </button>
      {open && <ul id={id + "-list"} role="listbox" aria-labelledby={id + "-label"}
        onMouseDown={event => event.preventDefault()}
        className={cn("panel z-40 max-h-[min(18rem,42dvh)] overflow-y-auto overscroll-contain p-1 shadow-2xl",
          inline ? "mt-1" : ["absolute inset-x-0", above ? "bottom-full mb-1" : "top-full mt-1"])}>
        {options.map((option, index) => <li key={option.value} id={id + "-" + index} role="option" aria-selected={index === selected}
          onClick={() => choose(index)}
          className={cn("flex min-h-11 cursor-pointer items-center gap-2.5 px-2 py-2 text-sm hover:bg-muted hover:text-primary aria-selected:text-primary",
            index === active && "bg-muted ring-1 ring-inset ring-primary/40")}>
          {option.icon}
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{option.label}</span>
          {index === selected && <Check aria-hidden className="size-4 text-primary" />}
        </li>)}
      </ul>}
    </div>
  </div>;
}
