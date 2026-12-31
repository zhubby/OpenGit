/**
 * [INPUT]: 受控错误分类、请求标识、可选业务文案和只读恢复动作。
 * [OUTPUT]: 双语局部错误、复制反馈、登录入口和遵守服务端等待期限的重读按钮。
 * [POS]: 各表单和列表共享，不展示原始响应，不重放写入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Copy } from "lucide-react";
import type { WriteFailure } from "@/lib/api/browser-write";
import { Button } from "./button";

export type FailureInfo = Pick<WriteFailure, "status" | "requestId" | "retryable" | "resyncRequired" | "uncertain" | "retryAt" | "kind" | "code">;

function reason(failure: FailureInfo) {
  if (failure.resyncRequired) return "resync";
  if (failure.code === "CSRF_REQUIRED") return "secureError";
  switch (failure.status) {
    case 401: return "expired";
    case 403: return "denied";
    case 404: return "resourceUnavailable";
    case 413: return "tooLarge";
    case 429: return "limited";
    case 501: return "unsupported";
    case 502: return "badResponse";
    case 503: case 504: return "offline";
    default: return { forbidden: "denied", conflict: "conflict", invalid: "invalid", unavailable: "connection" }[failure.kind];
  }
}

function Trace({ id }: { id: string }) {
  const t = useTranslations("common");
  const [feedback, setFeedback] = useState("");
  async function copy() {
    try { await navigator.clipboard.writeText(id); setFeedback(t("copiedId")); }
    catch { setFeedback(t("copyManually")); }
  }
  return <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-muted-foreground">
    <span>{t("requestId")}</span>
    <code className="min-w-0 select-all break-all text-foreground" dir="ltr">{id}</code>
    <Button size="sm" variant="ghost" onClick={copy} aria-label={t("copyId")}><Copy aria-hidden /></Button>
    <span role="status">{feedback}</span>
  </div>;
}

// 业务按钮和共用重读按钮同时遵守 HTTP Retry-After。首屏水合前也不能提前启用。
export function useRetrySeconds(retryAt?: number) {
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!retryAt) return;
    setNow(Date.now());
    const timer = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= retryAt) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [retryAt]);
  const waiting = !!retryAt && retryAt > now;
  return { waiting, seconds: waiting && now ? Math.ceil((retryAt - now) / 1000) : 0 };
}

export function RequestFailure({ failure, message, onRetry, authentication = false }: {
  failure: FailureInfo; message?: string; onRetry?: () => void; authentication?: boolean;
}) {
  const t = useTranslations("common");
  const { status, retryAt, requestId, uncertain, resyncRequired } = failure;
  const { waiting, seconds } = useRetrySeconds(retryAt);
  const canReload = !uncertain && (failure.retryable || resyncRequired || status === 0 || status === 502);
  return <div className="min-w-0 space-y-1 border-l-2 border-destructive bg-destructive/5 px-3 py-2 text-xs leading-5 text-foreground [overflow-wrap:anywhere]">
    <div role="alert" className="flex items-start gap-2 text-destructive">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div>{message && (authentication && status === 401 || ![401,403,404,413,429,501].includes(status)) && !resyncRequired ? message : t(reason(failure))}
        {uncertain && <p className="text-foreground">{t("unconfirmed")}</p>}
      </div>
    </div>
    {requestId && <Trace key={requestId} id={requestId} />}
    {seconds > 0 && <span>{t("waitSeconds", { seconds })}</span>}
    {status === 401 && !authentication && <Button asChild size="sm" variant="outline"><Link href="/login" prefetch={false}>{t("signInAgain")}</Link></Button>}
    {(status === 403 || status === 404) && <Button asChild size="sm" variant="outline"><Link href="/explore">{t("repositories")}</Link></Button>}
    {onRetry && canReload && <Button size="sm" variant="outline" disabled={waiting}
      onClick={() => { if (!retryAt || Date.now() >= retryAt) onRetry(); }}>{t(resyncRequired ? "refresh" : "retry")}</Button>}
  </div>;
}

export function ReadFailure({ failure }: { failure: FailureInfo }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return <div aria-busy={pending} className="mx-auto my-6 w-full max-w-lg px-3">
    <RequestFailure failure={failure} onRetry={pending ? undefined : () => start(() => router.refresh())} />
  </div>;
}
