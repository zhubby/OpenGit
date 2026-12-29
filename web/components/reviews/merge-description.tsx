/**
 * [INPUT]: 合并请求标题、描述、提交中状态及字段更新回调。
 * [OUTPUT]: 标题输入框、Markdown 富文本编辑器和与核心一致的字节限制反馈。
 * [POS]: 合并请求新建与详情编辑共用。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useTranslations } from "next-intl";
import { RichTextEditor } from "@/components/rich-text/editor";

type Props = {
  title: string;
  body: string;
  pending: boolean;
  onTitle: (title: string) => void;
  onBody: (body: string) => void;
};

export function mergeContentError(title: string, body: string) {
  const encoder = new TextEncoder();
  if (encoder.encode(title).length > 511) return "title_limit";
  if (encoder.encode(body).length > 65536) return "description_limit";
}

export function MergeDescription({ title, body, pending, onTitle, onBody }: Props) {
  const t = useTranslations("reviews");
  const error = mergeContentError(title, body);
  return <div className="grid min-w-0 grid-cols-1 gap-4">
    <label className="text-sm">
      <span className="flex h-7 items-center">{t("field_title")}</span>
      <input required maxLength={511} value={title} disabled={pending} onChange={event => onTitle(event.target.value)}
        className="mt-2 w-full border border-border bg-background p-3 text-sm focus:border-primary focus:outline-none" />
    </label>
    <RichTextEditor label={t("field_body")} value={body} disabled={pending} onChange={onBody} />
    {error && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
  </div>;
}
