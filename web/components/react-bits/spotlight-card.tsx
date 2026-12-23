/**
 * [INPUT]: 个人活动统计内容与当前卡片上的指针坐标。
 * [OUTPUT]: 跟随指针的柔光与边缘高亮。
 * [POS]: React Bits SpotlightCard 的终端主题适配，保留静态统计语义。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useRef, type PointerEvent, type ReactNode } from "react";
import styles from "./spotlight-card.module.css";

export function SpotlightCard({ children }: { children: ReactNode }) {
  const enabled = useRef<MediaQueryList | null>(null);
  function follow(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType === "touch") return;
    enabled.current ??= window.matchMedia("(hover: hover) and (prefers-reduced-motion: no-preference)");
    if (!enabled.current.matches) return;
    const card = event.currentTarget;
    const rect = card.getBoundingClientRect();
    card.style.setProperty("--light-x", `${Math.round(event.clientX - rect.left)}px`);
    card.style.setProperty("--light-y", `${Math.round(event.clientY - rect.top)}px`);
  }

  return (
    <div className={`${styles.card} border border-border bg-background/40 p-3`} onPointerMove={follow}>
      {children}
    </div>
  );
}
