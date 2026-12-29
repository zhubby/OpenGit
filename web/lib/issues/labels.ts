/**
 * [INPUT]: 仓库 ListMetadata 的标签字段与标签表单中的颜色。
 * [OUTPUT]: 仅含名称、描述和六位十六进制颜色的议题标签列表。
 * [POS]: 议题列表、编辑表单和标签管理 BFF 共用，不把原始颜色作为 CSS 传入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export type IssueLabel = { name: string; color: string; description: string };

export function labelColor(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^#?[0-9a-f]{6}$/i.test(value)) return;
  return value.replace(/^#/, "").toLowerCase();
}

export function projectLabels(metadata: Record<string, unknown>): IssueLabel[] {
  if (!Array.isArray(metadata.labels)) return [];
  return metadata.labels.flatMap((item): IssueLabel[] => {
    if (!item || typeof item.name !== "string" || !item.name.trim()) return [];
    return [{
      name: item.name,
      color: labelColor(item.color) ?? "859b92",
      description: typeof item.description === "string" ? item.description : "",
    }];
  });
}
