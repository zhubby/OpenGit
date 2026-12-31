/**
 * [INPUT]: 项目首屏、最后一项的十进制游标和项目续页响应。
 * [OUTPUT]: 保留已确认页面的项目列表、空状态与局部重试。
 * [POS]: 项目目录读取，空页结束，权限失效清空受保护数据。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { asFailure, readFailure, type WriteFailure } from "@/lib/api/browser-write";
import { projectCounter } from "@/lib/opengit/contracts";
import { RequestFailure } from "@/components/ui/request-failure";
import { Button } from "@/components/ui/button";

type Project = { id: string; name: string; owner: string; description: string };
type Page = { projects: Project[]; next: string };

export function ProjectList({ initial, next }: { initial: Project[]; next: string }) {
  const t = useTranslations("directory");
  const [page, setPage] = useState<Page>({ projects: initial, next });
  const [failure, setFailure] = useState<WriteFailure>();
  const [pending, setPending] = useState(false);
  const busy = useRef(false);

  async function load() {
    if (busy.current || (failure?.retryAt ?? 0) > Date.now()) return;
    busy.current = true;
    setPending(true);
    const after = failure?.resyncRequired ? "0" : page.next;
    try {
      const response = await fetch(`/api/projects?after=${after}&limit=50`, { cache: "no-store" });
      if (!response.ok) throw await readFailure(response);
      const { data } = await response.json() as { data: Page };
      const cursor = projectCounter(data.next);
      if (!Array.isArray(data.projects) || (data.projects.length ? BigInt(cursor) <= BigInt(after) : cursor !== "0")) throw new Error();
      setPage({ projects: after === "0" ? data.projects : [...page.projects, ...data.projects], next: cursor });
      setFailure(undefined);
    } catch (cause) {
      const failure = asFailure(cause);
      if (failure.kind === "forbidden") setPage({ projects: [], next: "0" });
      setFailure(failure);
    } finally { busy.current = false; setPending(false); }
  }

  return <section aria-label={t("projects_heading")} aria-busy={pending} className="min-w-0 space-y-4">
    {page.projects.map(project => <Link key={project.id} href={`/projects/${encodeURIComponent(project.id)}`} className="panel block p-5 hover:border-primary [overflow-wrap:anywhere]">
      <p className="text-xs text-muted-foreground">{project.owner}</p>
      <h2 className="mt-1 text-lg font-semibold">{project.name}</h2>
      <p className="mt-2 text-sm text-muted-foreground">{project.description}</p>
    </Link>)}
    {failure ? <RequestFailure failure={failure} onRetry={pending ? undefined : load} /> :
      page.next !== "0" ? <Button disabled={pending} variant="outline" onClick={load}>{t("projects_more")}</Button> :
        !page.projects.length && <p className="panel p-5 text-sm text-muted-foreground">{t("projects_empty")}</p>}
    {pending && <p role="status" className="text-sm text-muted-foreground">{t("projects_loading")}</p>}
  </section>;
}
