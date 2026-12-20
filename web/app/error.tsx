/**
 * [INPUT]: 路由渲染失败后的重试方法。
 * [OUTPUT]: 隐藏内部错误详情的恢复入口。
 * [POS]: Web 根路由错误边界。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";

export default function RouteError({ reset }: { reset: () => void }) {
  const t = useTranslations("common");
  return <div className="mx-auto max-w-lg px-5 py-24 text-center">
    <h1 role="alert" className="mb-5 text-xl text-destructive">{t("viewFailure")}</h1>
    <Button onClick={reset}>{t("retry")}</Button>
  </div>;
}
