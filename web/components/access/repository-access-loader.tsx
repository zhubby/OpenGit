/**
 * [INPUT]: 仓库路径与同源访问权限 BFF。
 * [OUTPUT]: 延迟读取的访问权限面板、加载状态和带追踪标识的可重试错误。
 * [POS]: 仓库设置常规标签的非阻塞访问权限标签内容，直接进入标签时仍由服务端先鉴权。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import type { RepositoryAccess } from "@/lib/access/contracts";
import { RequestFailure } from "@/components/ui/request-failure";
import { asFailure, readFailure, type WriteFailure } from "@/lib/api/browser-write";
import { LiveRepositoryAccess } from "./repository-access";

export function RepositoryAccessLoader({ repo }: { repo: string }) {
  const common = useTranslations("common");
  const path = `/api/repos/${repo.split("/").map(encodeURIComponent).join("/")}/access`;
  const [data, setData] = useState<RepositoryAccess>();
  const [pending, setPending] = useState(true);
  const [failed, setFailed] = useState<WriteFailure>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setPending(true);
    setFailed(undefined);
    setData(undefined);
    void fetch(path, { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw await readFailure(response);
        const body = await response.json().catch(() => ({}));
        if (!body.data) throw new Error("access_unavailable");
        if (!controller.signal.aborted) setData(body.data as RepositoryAccess);
      })
      .catch(error => {
        if (!controller.signal.aborted) setFailed(asFailure(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setPending(false);
      });
    return () => controller.abort();
  }, [path, attempt]);

  if (data) return <LiveRepositoryAccess data={data} />;
  return <section className="panel grid gap-3 p-5" aria-busy={pending}>
    {pending ? <p role="status" className="text-sm text-muted-foreground">{common("loading")}</p> :
      failed && <RequestFailure failure={failed} onRetry={() => setAttempt(value => value + 1)} />}
  </section>;
}
