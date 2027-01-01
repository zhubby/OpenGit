/**
 * [INPUT]: 当前仓库、访问权限、首页摘要及续页快照。
 * [OUTPUT]: 双语 Wiki 检索、加载提示、含已删除页面的目录和按需展开的新建表单。
 * [POS]: 仓库 Wiki 列表，写入成功跳到实际页面。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { BookOpen, ChevronRight, FileText, Files, Trash2 } from "lucide-react";
import { Avatar } from "@/components/account/avatar";
import { RelativeTime } from "@/components/localized-data";
import { RequestFailure } from "@/components/ui/request-failure";
import { readResource } from "@/lib/api/recovery";
import { browserWrite } from "@/lib/api/browser-write";
import { wikiPath, type Access, type WikiEntry, type WikiList } from "@/lib/knowledge";
import { repositoryPath } from "@/lib/resource-routes";
import { DirectoryHeader, DirectorySearch, EmptyList, More, useDirectory, useOperation } from "./shared";
import { WikiEditor } from "./wiki-editor";

export function WikiPage({ repo, access, initial }: { repo: string; access: Access; initial: WikiList }) {
  const t = useTranslations("knowledge");
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const write = useOperation();
  const api = "/api/repos/" + repo + "/wiki";
  const href = (path: string) => repositoryPath(repo) + "/wiki/" + wikiPath(path);
  const canCreate = !access.demo && !access.archived && access.role >= 3;
  const list = useDirectory({ rows: initial.pages, next: initial.next, snapshot: initial.snapshot },
    { q: "", deleted: false }, async ({ q, deleted }, after, snapshot = "0") => {
      if (access.demo) return {
        rows: initial.pages.filter(page => [page.title, page.path, page.body].some(value => value.includes(q))), next: "0",
      };
      const params = new URLSearchParams({ q, after, snapshot, deleted: deleted ? "1" : "0" });
      const data = await readResource<WikiList>(api + "?" + params);
      return { rows: data.pages, next: data.next, snapshot: data.snapshot };
    });

  return <div className="space-y-5">
    <DirectoryHeader kind="wiki" access={access} creating={creating} onCreate={canCreate ? () => setCreating(true) : undefined} />
    {creating ? <WikiEditor operation={write} onCancel={() => { write.clear(); setCreating(false); }}
      onSave={draft => write.run(async () => {
        const { page } = await browserWrite<{ page: WikiEntry }>(api, "POST", { ...draft, version: "0" });
        router.push(href(page.path));
        router.refresh();
      })} /> : <>
      <DirectorySearch label={t("searchPages")} query={list.query} onChange={list.setQuery}
        onSearch={() => list.apply()} disabled={list.disabled}>
        <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
          <input type="checkbox" className="size-4 accent-primary" checked={list.filters.deleted}
            disabled={list.disabled} onChange={event => list.apply({ deleted: event.target.checked })} />
          {t("includeDeleted")}
        </label>
      </DirectorySearch>
      {list.failure && <RequestFailure failure={list.failure} />}
      <section className="panel" aria-label={t("pages")} aria-busy={list.pending}>
        <div className="panel-heading">
          <h2 className="section-label flex items-center gap-2"><Files aria-hidden />{t("pages")}
            <span role="status" className="font-mono text-[var(--amber)]">{list.rows.length}{list.next !== "0" && "+"}</span>
          </h2>
          <span className="hidden text-xs text-muted-foreground sm:block">{t("lastUpdate")}</span>
        </div>
        <div className="divide-y divide-border">
          {list.rows.map(page => {
            const deleted = page.action === "deleted";
            const Icon = deleted ? Trash2 : FileText;
            return <Link prefetch={false} key={page.path} href={href(page.path)} className="group flex items-center gap-3 px-4 py-4 transition-colors hover:bg-muted sm:px-5">
              <Icon size={19} className={deleted ? "text-muted-foreground" : "text-primary"} aria-hidden />
              <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-[1fr_auto] sm:items-center">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-semibold group-hover:text-primary">{page.title}</h3>
                    {deleted && <span className="text-xs text-destructive">{t("deleted")}</span>}
                  </div>
                  <code className="mt-1 block break-all text-xs text-muted-foreground">{page.path}</code>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                  <span className="mr-1 text-[var(--amber)]">{t("version", { version: page.version })}</span>
                  <span className="[&_svg]:size-5"><Avatar name={page.author} /></span>
                  <span>{page.author}</span><span>·</span><RelativeTime value={page.updated} />
                </div>
              </div>
              <ChevronRight aria-hidden size={16} className="text-muted-foreground group-hover:text-primary" />
            </Link>;
          })}
        </div>
        {!list.rows.length && <EmptyList icon={BookOpen} heading={t("noPages")} description={t("pagesHint")}
          pending={list.pending} filtered={!!list.filters.q} reset={list.reset} />}
        {list.next !== "0" && <More disabled={list.disabled} onClick={list.more} />}
      </section>
    </>}
  </div>;
}
