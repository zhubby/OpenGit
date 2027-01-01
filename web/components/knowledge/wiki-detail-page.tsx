/**
 * [INPUT]: 当前 Wiki 修订、按时间倒序的摘要、路径、仓库角色与当前会话。
 * [OUTPUT]: Markdown 阅读、历史预览、版本条件编辑、删除和恢复确认。
 * [POS]: Wiki 详情。写入后从服务端重新读取最新版本与历史，删除记录不作为恢复来源。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { ArrowLeft, BookOpen, History, Pencil, RotateCcw, Trash2 } from "lucide-react";
import { Avatar } from "@/components/account/avatar";
import { DisplayTime, RelativeTime } from "@/components/localized-data";
import { RichText } from "@/components/rich-text/content";
import { Button } from "@/components/ui/button";
import { notify } from "@/components/ui/notify";
import { RequestFailure } from "@/components/ui/request-failure";
import { readResource } from "@/lib/api/recovery";
import { browserWrite } from "@/lib/api/browser-write";
import { wikiPath, type Access, type WikiEntry, type WikiHistory } from "@/lib/knowledge";
import { repositoryPath } from "@/lib/resource-routes";
import { Confirm, More, ReadOnly, useOperation } from "./shared";
import { WikiEditor } from "./wiki-editor";

export function WikiDetailPage({ repo, page, initialHistory, access }: {
  repo: string; page: WikiEntry; initialHistory: WikiHistory; access: Access;
}) {
  const t = useTranslations("knowledge");
  const router = useRouter();
  const [history, setHistory] = useState(initialHistory);
  const [preview, setPreview] = useState<WikiEntry>();
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState<"restore" | "delete">();
  const read = useOperation();
  const write = useOperation();
  const api = "/api/repos/" + repo + "/wiki/" + wikiPath(page.path);
  const canWrite = !access.demo && !access.archived && access.role >= 3;
  const shown = preview ?? page;
  const deleted = shown.action === "deleted";
  const busy = read.pending || write.pending;

  function view(item: WikiEntry) {
    if (item.version === page.version) { setPreview(undefined); read.clear(); return; }
    read.run(async () => {
      const data = await readResource<{ page: WikiEntry }>(api + "?version=" + item.version);
      setPreview(data.page);
      document.getElementById("wiki-article")?.scrollIntoView({ block: "start" });
    });
  }

  function more() {
    read.run(async () => {
      const { history: batch } = await readResource<{ history: WikiHistory }>(api + "?history=1&limit=20&before=" + history.next);
      setHistory({ versions: [...history.versions, ...batch.versions], next: batch.next });
    });
  }

  function update(method: "PATCH" | "POST" | "DELETE", fields: Record<string, string> = {}) {
    write.run(async () => {
      await browserWrite(api, method, { ...fields, version: page.version });
      setConfirm(undefined);
      setEditing(false);
      notify.success(t(method === "PATCH" ? "pageSaved" : method === "DELETE" ? "pageDeleted" : "pageRestored"));
      router.refresh();
    });
  }

  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <Link prefetch={false} className="inline-flex items-center gap-2 text-sm text-primary hover:underline" href={repositoryPath(repo) + "/wiki"}>
        <ArrowLeft size={16} aria-hidden />{t("allPages")}
      </Link>
      {!editing && <a href="#wiki-history" className="inline-flex items-center gap-2 text-xs text-muted-foreground hover:text-primary lg:hidden">
        <History size={15} aria-hidden />{t("history")}
      </a>}
      {!canWrite && <ReadOnly access={access} />}
      {!editing && !preview && canWrite && !deleted && <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setEditing(true)}><Pencil aria-hidden />{t("editPage")}</Button>
        <Button size="sm" variant="ghost" className="hover:text-destructive" disabled={busy} onClick={() => setConfirm("delete")}>
          <Trash2 aria-hidden />{t("deletePage")}
        </Button>
      </div>}
    </div>
    {editing ? <WikiEditor page={page} operation={write} onCancel={() => { write.clear(); setEditing(false); }}
      onSave={({ title, body }) => update("PATCH", { title, body })} /> :
      <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <article id="wiki-article" className="panel scroll-mt-20">
          <header className="space-y-3 border-b border-border p-4 sm:p-5">
            <div className="flex items-center gap-2 text-xs text-primary">
              <BookOpen size={16} aria-hidden /><code className="break-all">{page.path}</code>
            </div>
            <h1 className="text-2xl font-semibold sm:text-3xl">{shown.title}</h1>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">
              <span className="[&_svg]:size-5"><Avatar name={shown.author} /></span>
              <span>{shown.author}</span><span>·</span><DisplayTime value={shown.updated} />
              <span className="text-[var(--amber)]">{t("version", { version: shown.version })}</span>
            </div>
          </header>
          {preview && <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted px-4 py-3 text-xs sm:px-5">
            <span className="text-[var(--amber)]">{t("pastVersion", { version: shown.version })}</span>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => view(page)}>{t("backCurrent")}</Button>
              {canWrite && !deleted && <Button size="sm" disabled={busy} onClick={() => setConfirm("restore")}>
                <RotateCcw aria-hidden />{t("restore")}
              </Button>}
            </div>
          </div>}
          {deleted || !shown.body ? <p className="p-5 text-sm leading-6 text-muted-foreground">
            {t(deleted ? "deletedHint" : "emptyPage")}</p> : <RichText body={shown.body} />}
        </article>
        <aside id="wiki-history" className="panel scroll-mt-20" aria-label={t("history")} aria-busy={read.pending}>
          <div className="panel-heading">
            <h2 className="section-label flex items-center gap-2"><History aria-hidden />{t("history")}</h2>
          </div>
          {read.failure && <RequestFailure failure={read.failure} />}
          <ol className="divide-y divide-border">
            {history.versions.map(item => <li key={item.version}>
              <button className="w-full border-l-2 border-transparent px-4 py-3 text-left text-xs transition-colors hover:bg-muted aria-pressed:border-primary aria-pressed:bg-muted"
                type="button" aria-pressed={item.version === shown.version} disabled={read.disabled || write.pending} onClick={() => view(item)}>
                <span className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-primary">{t("version", { version: item.version })}</span>
                  <span className="text-muted-foreground">{t(item.action, { version: item.sourceVersion })}</span>
                </span>
                <span className="mt-2 flex flex-wrap justify-between gap-1 text-muted-foreground [overflow-wrap:anywhere]">
                  <span>{item.author}</span><RelativeTime value={item.updated} />
                </span>
              </button>
            </li>)}
          </ol>
          {history.next !== "0" && <More disabled={read.disabled || write.pending} onClick={more} />}
        </aside>
      </div>}
    {confirm && <Confirm title={t(confirm === "delete" ? "deletePage" : "restore")}
      detail={confirm === "delete" ? t("deleteDetail", { title: page.title }) : t("restoreDetail", { version: shown.version })}
      destructive={confirm === "delete"} operation={write} onCancel={() => { setConfirm(undefined); write.clear(); }}
      action={() => confirm === "delete" ? update("DELETE") : update("POST", { sourceVersion: shown.version })} />}
  </div>;
}
