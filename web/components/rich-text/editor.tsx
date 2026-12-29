/**
 * [INPUT]: 字段名、Markdown 正文及编辑状态。
 * [OUTPUT]: 按需加载的可视化与 Markdown 双模式编辑器。
 * [POS]: 议题、合并请求和发布表单的统一客户端入口。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import dynamic from "next/dynamic";

export const RichTextEditor = dynamic(() => import("./visual-editor"), {
  ssr: false,
  loading: () => <div className="min-h-80 border border-border bg-background" aria-busy="true" />,
});
