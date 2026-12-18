/**
 * [INPUT]: PxlKit 的 pixel surface、状态 tone 和进度数值。
 * [OUTPUT]: 与 OpenGit token 对齐的像素徽章、进度条和加载状态。
 * [POS]: Web 原型的 PxlKit 适配层，隐藏第三方组件的直接依赖。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

"use client";

import { PixelBadge, PixelProgress, PixelSpinner, PxlKitSurfaceProvider } from "@pxlkit/ui-kit";
export { PixelKbd } from "@pxlkit/ui-kit";
import type { ReactNode } from "react";

type PxlTone = "green" | "cyan" | "gold" | "red" | "purple" | "pink";

export function PxlKitProvider({ children }: { children: ReactNode }) {
  return <PxlKitSurfaceProvider surface="pixel">{children}</PxlKitSurfaceProvider>;
}

export function PxlBadge({ children, tone = "green", className }: {
  children: ReactNode;
  tone?: PxlTone;
  className?: string;
}) {
  return <PixelBadge tone={tone} size="sm" variant="soft" className={`og-badge ${className ?? ""}`}>{children}</PixelBadge>;
}

export function PxlMeter({ label, value, tone = "green" }: {
  label: string;
  value: number;
  tone?: PxlTone;
}) {
  return <PixelProgress label={label} value={value} tone={tone} showValue />;
}

export function PxlLoading({ label = "Loading" }: { label?: string }) {
  return <span className="inline-flex items-center gap-2 text-xs text-muted-foreground" role="status" aria-busy="true">
    <PixelSpinner size="sm" decorative />{label}
  </span>;
}
