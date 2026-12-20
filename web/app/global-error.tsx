/**
 * [INPUT]: 根布局或语言上下文本身失败时的恢复回调。
 * [OUTPUT]: 无外部资源和翻译服务依赖的最小英语恢复文档。
 * [POS]: 根级异常兜底，避免再次请求故障的账号偏好或词典。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

export default function GlobalError({ reset }: { reset: () => void }) {
  return <html lang="en"><body style={{ fontFamily: "system-ui, sans-serif", padding: "3rem", lineHeight: 1.6 }}>
    <h1 role="alert">This page could not be loaded.</h1>
    <p>Please try again.</p>
    <button onClick={reset} style={{ minHeight: 44, padding: "0.5rem 1rem" }}>Retry</button>
  </body></html>;
}
