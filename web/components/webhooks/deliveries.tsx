/**
 * [INPUT]: 订阅的最近投递状态和十进制秒级时间戳。
 * [OUTPUT]: 双语状态、事件、尝试次数、HTTP 结果、失败码及下次重试时间。
 * [POS]: 设置页只读投递摘要，首条默认展开，历史记录按需展开。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useTranslations } from "next-intl";
import { DisplayTime } from "@/components/localized-data";
import type { Webhook } from "@/lib/webhooks/contracts";

function Delivery({ delivery }: { delivery: Webhook["deliveries"][number] }) {
  const t = useTranslations("webhooks");
  const color = delivery.status === "success" ? "text-primary" : delivery.status === "failed" ? "text-destructive" : "text-[var(--amber)]";
  return <div className="grid gap-1.5 py-2 text-xs text-muted-foreground">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className={color}>{t(delivery.status)}</span>
      <code className="min-w-0 text-foreground [overflow-wrap:anywhere]">{delivery.action} #{delivery.event}</code>
      {delivery.httpStatus !== "0" && <span>HTTP {delivery.httpStatus}</span>}
      {delivery.error && <code className="min-w-0 text-destructive [overflow-wrap:anywhere]">{delivery.error}</code>}
    </div>
    <div className="flex flex-wrap gap-x-3 gap-y-1">
      <span>{t("attempts", { count: delivery.attempts })}</span>
      <DisplayTime value={delivery.updated} />
    </div>
    {delivery.status === "retrying" && delivery.nextAttempt !== "0" && <p>{t("next_attempt")} <DisplayTime value={delivery.nextAttempt} /></p>}
  </div>;
}

export function Deliveries({ deliveries }: Pick<Webhook, "deliveries">) {
  const t = useTranslations("webhooks");
  const [current, ...previous] = deliveries;
  if (!current) return <p className="text-xs text-muted-foreground">{t("no_deliveries")}</p>;
  return <div className="border-t border-border pt-3">
    <h4 className="text-xs font-semibold">{t("recent")}</h4>
    <Delivery delivery={current} />
    {previous.length > 0 && <details>
      <summary className="cursor-pointer text-xs text-primary">{t("previous", { count: previous.length })}</summary>
      <div className="divide-y divide-border">{previous.map(item => <Delivery key={item.event} delivery={item} />)}</div>
    </details>}
  </div>;
}
