/**
 * [INPUT]: 协议中的主题、分类、状态及当前写入操作。
 * [OUTPUT]: 分类和状态标识、发起与修改讨论的双语表单。
 * [POS]: 讨论列表和主题详情共用，仅翻译内建 general 分类。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { CheckCheck, CircleCheck, MessageCircle, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RequestFailure } from "@/components/ui/request-failure";
import { Select } from "@/components/ui/select";
import type { Topic } from "@/lib/knowledge";
import type { useOperation } from "./shared";

export function TopicState({ topic }: { topic: Topic }) {
  const t = useTranslations("knowledge");
  const Icon = topic.closed ? CircleCheck : MessageCircle;
  return <span className="inline-flex flex-wrap items-center gap-3 text-xs">
    <span className={topic.closed ? "inline-flex items-center gap-1.5 text-muted-foreground" : "inline-flex items-center gap-1.5 text-primary"}>
      <Icon size={15} aria-hidden />{t(topic.closed ? "closed" : "open")}
    </span>
    {topic.answer !== "0" && <span className="inline-flex items-center gap-1.5 text-[var(--amber)]">
      <CheckCheck size={15} aria-hidden />{t("answered")}
    </span>}
  </span>;
}

export function Category({ name }: { name: string }) {
  const t = useTranslations("knowledge");
  return <span className="border border-border bg-background px-2 py-0.5 text-xs text-[var(--blue)] [overflow-wrap:anywhere]">
    {name === "general" ? t("general") : name}
  </span>;
}

export function TopicEditor({ topic, categories, selected, operation, onSubmit, onCancel }: {
  topic?: Topic; categories?: string[]; selected?: string; operation: ReturnType<typeof useOperation>;
  onSubmit: (value: Pick<Topic, "title" | "body" | "category">) => void; onCancel: () => void;
}) {
  const t = useTranslations("knowledge");
  const [title, setTitle] = useState(topic?.title ?? "");
  const [body, setBody] = useState(topic?.body ?? "");
  const [category, setCategory] = useState(topic?.category ?? (selected || categories?.[0] || "general"));
  const label = t(topic ? "editTopic" : "newTopic");
  const unchanged = topic && topic.title === title && topic.body === body;
  return <form className="panel" aria-label={label} onSubmit={event => {
    event.preventDefault();
    onSubmit({ title, body, category });
  }}>
    <div className="panel-heading"><h2 className="font-semibold">{label}</h2></div>
    <div className="grid min-w-0 gap-4 p-4 text-sm sm:p-5">
      <div className={categories ? "grid gap-4 sm:grid-cols-[minmax(0,1fr)_14rem]" : ""}>
        <label className="grid min-w-0 gap-2">{t("topicTitle")}
          <input autoFocus required className="og-input" value={title} onChange={event => setTitle(event.target.value)}
            disabled={operation.pending} placeholder={t("titleHint")} />
        </label>
        {categories && <Select label={t("category")} value={category} onChange={setCategory} disabled={operation.pending}
          options={categories.map(value => ({ value, label: value === "general" ? t("general") : value }))} />}
      </div>
      <label className="grid min-w-0 gap-2">{t("topicBody")}
        <textarea required rows={8} className="og-input" value={body} onChange={event => setBody(event.target.value)}
          disabled={operation.pending} placeholder={t("topicHint")} />
      </label>
      {operation.failure && <RequestFailure failure={operation.failure} />}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" disabled={operation.pending} onClick={onCancel}>{t("cancel")}</Button>
        <Button type="submit" disabled={operation.disabled || unchanged || !title.trim() || !body.trim()}>
          {!topic && <Send aria-hidden />}{t(topic ? "save" : "createTopic")}
        </Button>
      </div>
    </div>
  </form>;
}
