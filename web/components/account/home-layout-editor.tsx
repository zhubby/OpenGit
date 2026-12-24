/**
 * [INPUT]: 当前账号的版本化主页布局或演示默认布局。
 * [OUTPUT]: 通过上移、下移和保存操作维护白名单区块顺序。
 * [POS]: P2-3 界面设置中的主页布局编辑器，不允许输入任意组件 ID。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, ChevronUp, Save } from "lucide-react";
import { browserWrite, WriteFailure } from "@/lib/api/browser-write";
import { DEFAULT_HOME_LAYOUT, type HomeBlock, type HomeLayout } from "@/lib/account/home-layout";

export function HomeLayoutEditor({ initial, demo = false }: { initial: HomeLayout; demo?: boolean }) {
  const t = useTranslations("account");
  const [blocks, setBlocks] = useState<HomeBlock[]>(initial.blocks);
  const [version, setVersion] = useState(initial.version);
  const [pending, setPending] = useState(false);
  const [state, setState] = useState<"idle" | "saved" | "conflict" | "error">("idle");

  function move(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= blocks.length || pending) return;
    const next = [...blocks];
    [next[index], next[target]] = [next[target], next[index]];
    setBlocks(next); setState("idle");
  }

  async function save() {
    if (pending) return;
    setPending(true); setState("idle");
    try {
      if (demo) {
        setVersion(String(Number(version) + 1));
      } else {
        const result = await browserWrite<HomeLayout>("/api/account/home-layout", "PUT", { blocks, version });
        setBlocks(result.blocks); setVersion(result.version);
      }
      setState("saved");
    } catch (error) {
      setState(error instanceof WriteFailure && error.kind === "conflict" ? "conflict" : "error");
    } finally { setPending(false); }
  }

  return <div className="p-4 sm:p-5">
    <ol className="grid gap-2" aria-label={t("homeLayoutBlocks")}>
      {blocks.map((block, index) => <li key={block} className="flex min-h-11 items-center gap-3 border border-border px-3 py-2 text-sm">
        <span className="w-6 shrink-0 text-xs text-muted-foreground">{index + 1}</span>
        <span className="min-w-0 flex-1">{t(`homeLayout.${block}`)}</span>
        <button type="button" className="terminal-button min-h-9 min-w-9 px-2" onClick={() => move(index, -1)} disabled={index === 0 || pending} aria-label={t("homeLayoutMoveUp")}><ChevronUp size={16} aria-hidden /></button>
        <button type="button" className="terminal-button min-h-9 min-w-9 px-2" onClick={() => move(index, 1)} disabled={index === blocks.length - 1 || pending} aria-label={t("homeLayoutMoveDown")}><ChevronDown size={16} aria-hidden /></button>
      </li>)}
    </ol>
    <div className="mt-4 flex flex-wrap items-center gap-3">
      <button type="button" className="terminal-button inline-flex min-h-10 items-center gap-2" onClick={save} disabled={pending}><Save size={15} aria-hidden />{t(pending ? "homeLayoutSaving" : "homeLayoutSave")}</button>
      {demo && <span className="text-xs text-[var(--amber)]">{t("homeLayoutDemo")}</span>}
      {state === "saved" && <span role="status" className="text-xs text-primary">{t("homeLayoutSaved")}</span>}
      {state === "error" && <span role="alert" className="text-xs text-destructive">{t("homeLayoutFailure")}</span>}
      {state === "conflict" && <span role="alert" className="text-xs text-destructive">{t("homeLayoutConflict")} <button type="button" className="terminal-link ml-1" onClick={() => window.location.reload()}>{t("retry")}</button></span>}
    </div>
    {blocks.length !== DEFAULT_HOME_LAYOUT.length && <p role="alert" className="mt-2 text-xs text-destructive">{t("homeLayoutFailure")}</p>}
  </div>;
}
