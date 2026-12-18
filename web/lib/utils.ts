/**
 * [INPUT]: 组件变体和调用方的样式。
 * [OUTPUT]: 合并同类 Tailwind 样式后的类名。
 * [POS]: shadcn/ui 公用工具。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
