/**
 * [INPUT]: 当前语言的富文本词典和 GFM 脚注序号。
 * [OUTPUT]: 脚注标题和区分重复引用的返回链接名称。
 * [POS]: Wiki、富文本和仓库 README 共用的 Markdown 展示配置。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
export function footnoteOptions(t: (key: string, values?: { reference: string }) => string) {
  return {
    footnoteLabel: t("footnotes"),
    footnoteBackLabel: (index: number, occurrence: number) => t("backToReference", {
      reference: String(index + 1) + (occurrence > 1 ? "-" + occurrence : ""),
    }),
  };
}
