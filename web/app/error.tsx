/**
 * [INPUT]: 路由渲染失败后的重试方法。
 * [OUTPUT]: 隐藏内部错误详情的恢复入口。
 * [POS]: Web 根路由错误边界。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { Button } from "@/components/ui/button";

export default function RouteError({ reset }: { reset: () => void }) {
  return <div className="mx-auto max-w-lg px-5 py-24 text-center">
    <h1 role="alert" className="mb-5 text-xl text-destructive">Could not load this view.</h1>
    <Button onClick={reset}>Try again</Button>
  </div>;
}
