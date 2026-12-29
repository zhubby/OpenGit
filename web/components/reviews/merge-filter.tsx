/**
 * [INPUT]: MR 状态、选中回调和演示列表的可选计数。
 * [OUTPUT]: 支持键盘操作和焦点管理的主题下拉筛选。
 * [POS]: 真实与演示 MR 列表共用，只有完整列表才显示各状态数量。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useTranslations } from "next-intl";
import { Select } from "@/components/ui/select";

const states = ["", "open", "merged", "closed"] as const;
export type MergeFilterState = typeof states[number];
const labels = { "": "All", open: "Open", merged: "Merged", closed: "Closed" } as const;

type Props = {
  value: MergeFilterState;
  onChange: (value: MergeFilterState) => void;
  count?: (value: MergeFilterState) => number;
  disabled?: boolean;
};

export function MergeFilter({ value, onChange, count, disabled }: Props) {
  const t = useTranslations("reviews");
  const options = states.map(state => ({
    value: state,
    label: t(labels[state]) + (count ? ` ${count(state)}` : ""),
  }));
  return <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
    <span className="text-muted-foreground" aria-hidden>{t("filter_merge_requests")}</span>
    <div className="w-36 max-w-full">
      <Select compact label={t("filter_merge_requests")} options={options} value={value} onChange={onChange} disabled={disabled} />
    </div>
  </div>;
}
