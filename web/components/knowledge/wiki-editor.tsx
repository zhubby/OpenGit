/**
 * [INPUT]: 可选的当前版本、原始 Markdown 字符串和保存回调。
 * [OUTPUT]: 共用的新建和编辑表单、路径提示、原文预览与提交失败后的草稿。
 * [POS]: Wiki 页面编辑器，不把预览结果写回 Markdown。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Eye, FileCode2, Save } from "lucide-react";
import { RichText } from "@/components/rich-text/content";
import { Button } from "@/components/ui/button";
import { RequestFailure } from "@/components/ui/request-failure";
import type { WikiEntry } from "@/lib/knowledge";
import type { useOperation } from "./shared";

type Draft = Pick<WikiEntry, "path" | "title" | "body">;

export function WikiEditor({ page, operation, onSave, onCancel }: {
  page?: WikiEntry; operation: ReturnType<typeof useOperation>; onSave: (draft: Draft) => void; onCancel: () => void;
}) {
  const t = useTranslations("knowledge");
  const [path, setPath] = useState(page?.path ?? "");
  const [title, setTitle] = useState(page?.title ?? "");
  const [body, setBody] = useState(page?.body ?? "");
  const [preview, setPreview] = useState(false);
  const heading = t(page ? "editPage" : "newPage");
  const unchanged = page && title === page.title && body === page.body;
  return <form className="panel" aria-label={heading} onSubmit={event => {
    event.preventDefault();
    onSave({ path, title, body });
  }}>
    <div className="panel-heading">
      <h2 className="font-semibold">{heading}</h2>
      {page && <code className="break-all text-xs text-muted-foreground">{page.path}</code>}
    </div>
    <div className="space-y-4 p-4 text-sm sm:p-5">
      <div className={page ? "" : "grid gap-4 md:grid-cols-2"}>
        {!page && <div className="min-w-0">
          <label className="grid gap-2">{t("path")}
            <input autoFocus required className="og-input" value={path} disabled={operation.pending}
              onChange={event => setPath(event.target.value)} placeholder={t("pathExample")} aria-describedby="wiki-path-help" />
          </label>
          <p id="wiki-path-help" className="mt-1.5 text-xs leading-5 text-muted-foreground">{t("pathHelp")}</p>
        </div>}
        <label className="grid min-w-0 content-start gap-2">{t("pageTitle")}
          <input autoFocus={!!page} required className="og-input" value={title} disabled={operation.pending}
            onChange={event => setTitle(event.target.value)} />
        </label>
      </div>
      <div className="min-w-0 border border-border bg-background">
        <div role="group" aria-label={t("pageBody")} className="flex flex-wrap gap-1 border-b border-border bg-card p-1.5">
          {([false, true] as const).map(mode => <Button key={String(mode)} size="sm" variant="ghost"
            aria-pressed={preview === mode} className="aria-pressed:bg-muted aria-pressed:text-primary" onClick={() => setPreview(mode)}>
            {mode ? <Eye aria-hidden /> : <FileCode2 aria-hidden />}{t(mode ? "preview" : "markdown")}
          </Button>)}
        </div>
        {preview ? <div className="min-h-64">{body.trim() ? <RichText body={body} />
          : <p className="p-5 text-muted-foreground">{t("emptyPreview")}</p>}</div>
          : <textarea aria-label={t("pageBody")} value={body} onChange={event => setBody(event.target.value)}
            rows={12} disabled={operation.pending} placeholder={t("bodyPlaceholder")}
            className="block w-full resize-y bg-transparent p-4 font-mono text-sm leading-6" />}
      </div>
      {operation.failure && <RequestFailure failure={operation.failure}
        message={!page && operation.failure.status === 409 ? t("pathTaken") : undefined} />}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" onClick={onCancel} disabled={operation.pending}>{t("cancel")}</Button>
        <Button type="submit" disabled={operation.disabled || !path.trim() || !title.trim() || unchanged}>
          <Save aria-hidden />{t(page ? "save" : "savePage")}
        </Button>
      </div>
    </div>
  </form>;
}
