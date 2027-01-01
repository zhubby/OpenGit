/**
 * [INPUT]: 依时间排列的滚动 24 小时提交统计和贡献总数。
 * [OUTPUT]: 七行贡献图、零提交空格、八档绿色图例与可悬浮、轻触或键盘查看的 UTC 时段和提交次数。
 * [POS]: 个人主页统计面板，窄栏分为上下两组，每组 13 周。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { useTranslations } from "next-intl";
import type { HomeStatsBucket } from "@/lib/home-stats";

const shades = [
  "border border-border bg-muted/40",
  "bg-[#174730]", "bg-[#1b603c]", "bg-[#207a47]", "bg-[#289552]",
  "bg-[#39af5e]", "bg-[#50c96e]", "bg-[#6fe381]", "bg-primary",
];
const half = 13 * 7;

function contributionShades(buckets: HomeStatsBucket[]) {
  // 仅按非零提交量的不同取值分档，空白天数和极端峰值不挤占中间色阶。
  const counts = [...new Set(buckets.map(day => day.commits))].filter(count => count !== "0");
  counts.sort((a, b) => Number(BigInt(a) - BigInt(b)));
  const colors = new Map(counts.map((count, rank) => [
    count, shades[1 + Math.round(rank * (shades.length - 2) / Math.max(1, counts.length - 1))],
  ]));
  return buckets.map(day => colors.get(day.commits) ?? shades[0]);
}

function utcTime(seconds: string) {
  return new Date(Number(seconds) * 1000).toISOString().slice(0, 16).replace("T", " ");
}

type Tip = { index: number; x: number; y: number; below: boolean };

export function ContributionGrid({ buckets, total }: { buckets: HomeStatsBucket[]; total: string }) {
  const t = useTranslations("home");
  const [tip, setTip] = useState<Tip | null>(null);
  const [focused, setFocused] = useState(buckets.length - 1);
  const cells = useMemo(() => {
    const colors = contributionShades(buckets);
    return buckets.map((day, index) => ({
      color: colors[index],
      label: t("contribution_commits", { count: day.commits }),
      range: `${utcTime(day.start)} – ${utcTime(day.end)} UTC`,
    }));
  }, [buckets, t]);

  const active = tip && cells[tip.index];
  const open = !!active;
  useEffect(() => {
    if (!open) return;
    function dismiss(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") setTip(null);
    }
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [open]);

  function show(cell: HTMLButtonElement, index: number) {
    const below = cell.getBoundingClientRect().top < 120;
    setTip({ index, x: cell.offsetLeft + cell.offsetWidth / 2, y: cell.offsetTop + (below ? cell.offsetHeight : 0), below });
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const moves: Record<string, number> = {
      ArrowLeft: focused - 7, ArrowRight: focused + 7, ArrowUp: focused - 1, ArrowDown: focused + 1,
      Home: 0, End: cells.length - 1,
    };
    if (!Object.hasOwn(moves, event.key)) return;
    event.preventDefault();
    event.currentTarget.querySelectorAll("button")[moves[event.key]]?.focus();
  }

  return <>
    <div role="group" aria-label={t("contribution_grid", { count: total })}
      className="relative grid gap-y-3 @min-[440px]:grid-cols-2 @min-[440px]:gap-1"
      onKeyDown={navigate} onPointerLeave={event => { if (event.pointerType !== "touch") setTip(null); }}>
      {[0, half].map(start => <div key={start} className="grid grid-flow-col grid-rows-7 auto-cols-fr gap-[3px] @min-[440px]:gap-1">
        {cells.slice(start, start + half).map(({ color, label, range }, offset) => {
          const index = start + offset;
          const selected = tip?.index === index;
          return <button key={index} type="button" tabIndex={focused === index ? 0 : -1}
            aria-label={`${label} · ${range}`}
            className={`aspect-square min-w-0 ${color} ${selected ? "outline outline-1 outline-offset-1 outline-foreground" : ""}`}
            onPointerEnter={event => { if (event.pointerType !== "touch") show(event.currentTarget, index); }}
            onClick={event => show(event.currentTarget, index)}
            onFocus={event => { setFocused(index); show(event.currentTarget, index); }}
            onBlur={() => setTip(null)} />;
        })}
      </div>)}
      {active && tip && <div role="tooltip" className={`pointer-events-none absolute z-10 w-64 max-w-full border border-primary/50 bg-background px-2 py-1.5 text-center text-xs shadow-md ${tip.below ? "mt-2" : "-mt-2 -translate-y-full"}`}
        style={{ left: `clamp(0px, ${tip.x}px - 8rem, 100% - 16rem)`, top: tip.y }}>
        <div className="text-primary">{active.label}</div>
        <div className="text-muted-foreground">{active.range}</div>
      </div>}
    </div>
    <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-xs text-muted-foreground">
      <span>{t("contribution_scope")}</span>
      <span className="flex items-center gap-1" aria-hidden>
        {t("contribution_less")}
        {shades.map(color => <span key={color} className={`size-2.5 ${color}`} />)}
        {t("contribution_more")}
      </span>
    </div>
  </>;
}
