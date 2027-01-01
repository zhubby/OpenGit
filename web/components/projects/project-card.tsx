/**
 * [INPUT]: 工作项摘要、仓库 ID 对应的可见路径、看板列和写入权限。
 * [OUTPUT]: 按议题或合并请求跳转的卡片、状态和可用的移动操作。
 * [POS]: 缺少工作项详情时仅在点击后按原仓库 ID 确认类型。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ArrowRightLeft, ChevronDown, CircleCheck, CircleDot, GitMerge, GitPullRequest, SquareDashed } from "lucide-react";
import { repositoryHref, repositoryPath } from "@/lib/resource-routes";
import type { Card, Column } from "@/lib/projects/model";
import { asFailure, readFailure, type WriteFailure } from "@/lib/api/browser-write";
import { RequestFailure } from "@/components/ui/request-failure";

export function ProjectCard({ item, repo, columns, canMove, busy, onMove }: {
  item: Card; repo?: string; columns: Column[]; canMove: boolean; busy: boolean; onMove: (column: string) => void;
}) {
  const t = useTranslations("directory");
  const router = useRouter();
  const [resolving, setResolving] = useState(false);
  const [failure, setFailure] = useState<WriteFailure>();
  const mr = item.kind === "mr";
  const reference = (repo ?? t("project_repository_unknown")) + (mr ? "!" : "#") + item.number;
  const Icon = !item.kind ? SquareDashed : mr ? item.state === "merged" ? GitMerge : GitPullRequest
    : item.state === "closed" ? CircleCheck : CircleDot;
  const color = item.state === "closed" || item.state === "merged" ? "text-[var(--retro-purple)]" : mr ? "text-[var(--blue)]" : "text-primary";

  async function resolve() {
    setResolving(true);
    setFailure(undefined);
    try {
      const response = await fetch(`/api/repository-lookup/${encodeURIComponent(item.repo)}?number=${item.number}`, { cache: "no-store" });
      if (!response.ok) throw await readFailure(response);
      const { data } = await response.json();
      router.push(repositoryHref(data.owner, data.name) + (data.kind === "mr" ? "/pulls/" : "/issues/") + item.number);
    } catch (cause) { setFailure(asFailure(cause)); }
    finally { setResolving(false); }
  }

  const heading = <>
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      <Icon size={15} className={color} aria-hidden />
      <span className="min-w-0 flex-1 font-mono [overflow-wrap:anywhere]">{reference}</span>
      {item.state && <span className={color}>{t(item.state === "merged" ? "project_merged" : item.state === "closed" ? "project_closed" : "project_open")}</span>}
    </span>
    <span className="mt-2 block text-sm font-semibold leading-6 [overflow-wrap:anywhere] group-hover:text-primary">
      {item.title || t("project_view_item")}
    </span>
  </>;
  return <article className="min-w-0 border border-border bg-muted p-3.5 transition-colors hover:border-[var(--retro-border-strong)]">
    {repo && item.kind ? <Link className="group block" prefetch={false}
      href={repositoryPath(repo) + (mr ? "/pulls/" : "/issues/") + item.number}>{heading}</Link>
      : <button type="button" className="group block w-full text-left" disabled={resolving} onClick={resolve}>{heading}</button>}
    {failure && <RequestFailure failure={failure} />}
    {item.note && <p className="mt-2 whitespace-pre-wrap border-l-2 border-[var(--retro-border-strong)] pl-2 text-xs leading-5 text-muted-foreground">{item.note}</p>}
    {item.labels.length > 0 && <div className="mt-3 flex flex-wrap gap-1.5">
      {item.labels.map(label => <span key={label} className="min-w-0 border border-border bg-card px-2 py-0.5 text-[11px] text-muted-foreground [overflow-wrap:anywhere]">{label}</span>)}
    </div>}
    {canMove && <div className="relative mt-3 border-t border-border pt-1 text-muted-foreground focus-within:text-primary hover:text-primary">
      <ArrowRightLeft aria-hidden size={14} className="pointer-events-none absolute bottom-3 left-0" />
      <select value={item.column} aria-label={t("project_move", { item: reference })} disabled={busy}
        onChange={event => onMove(event.target.value)}
        className="block min-h-10 w-full min-w-0 appearance-none truncate bg-transparent px-6 text-xs disabled:opacity-60">
        {columns.map(col => <option className="bg-card text-foreground" key={col.id} value={col.id}>{col.name}</option>)}
      </select>
      <ChevronDown aria-hidden size={14} className="pointer-events-none absolute right-0 bottom-3" />
    </div>}
  </article>;
}
