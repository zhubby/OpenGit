/**
 * [INPUT]: 议题已有标签和当前仓库标签定义。
 * [OUTPUT]: 带颜色与描述的标签，未匹配时照常展示名称。
 * [POS]: 议题列表与详情共用的只读标签。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { IssueLabel } from "@/lib/issues/labels";

export function IssueLabels({ names, labels }: { names: string[]; labels?: IssueLabel[] }) {
  return names.map(name => {
    const label = labels?.find(item => item.name === name);
    return <span key={name} title={label?.description || undefined}
      className="inline-flex max-w-full items-center gap-1.5 border border-border px-1.5 py-0.5 text-xs text-foreground">
      {label && <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: "#" + label.color }} />}
      <bdi className="min-w-0 [overflow-wrap:anywhere]">{name}</bdi>
    </span>;
  });
}
