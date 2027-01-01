/**
 * [INPUT]: OpenGit 自绘的点阵图标、所在区域的高亮状态。
 * [OUTPUT]: 用 PxlKit 渲染的装饰性图标，名称由旁边的文本提供。
 * [POS]: 全局导航、仓库分区（含讨论区、Wiki 与 Git 标签）与内容标题共享的图形资源。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { PxlKitIcon } from "@pxlkit/core";

// 8 × 8 点阵，正方形像素按 2 倍尺寸呈现。
const glyphs = {
  home: ["...gg...", "..gggg..", ".gggggg.", "gggggggg", ".g....g.", ".g.gg.g.", ".g.gg.g.", ".gggggg."],
  repo: [".gggggg.", "gg...g.g", "gg...g.g", "gg...g.g", "gggggggg", "g......g", "gggggggg", "...gg..."],
  inbox: ["..gggg..", ".g....g.", ".g....g.", ".g....g.", "g......g", "gggggggg", "........", "...gg..."],
  org: ["...gg...", "..g..g..", "...gg...", "........", ".gg..gg.", "g..gg..g", "g..gg..g", "gggggggg"],
  server: ["gggggggg", "g.g....g", "gggggggg", "........", "gggggggg", "g.g....g", "gggggggg", "........"],
  code: [".....g..", "..g..g..", ".g..g.g.", "g...g..g", "g..g...g", ".g.g..g.", "..g..g..", "..g....."],
  stats: ["......gg", "......gg", "...gg.gg", "...gg.gg", "gg.gg.gg", "gg.gg.gg", "gg.gg.gg", "gg.gg.gg"],
  issue: ["..gggg..", ".g....g.", "g..gg..g", "g..gg..g", "g......g", "g..gg..g", ".g....g.", "..gggg.."],
  merge: [".g...gg.", "g.g.g..g", ".g...gg.", ".g....g.", ".ggggg..", ".g......", "g.g.....", ".g......"],
  release: ["...gg...", "...gg...", "...gg...", ".g.gg.g.", "..gggg..", "...gg...", "g......g", "gggggggg"],
  forum: [".gggggg.", "g......g", "g.gggg.g", "g......g", "g.gg...g", ".gg.ggg.", "..gg....", "..g....."],
  wiki: [".gg..gg.", "g..gg..g", "g..gg..g", "g..gg..g", "g..gg..g", "g..gg..g", "ggg..ggg", "...gg..."],
  tag: ["ggggg...", "g....g..", "g.g...g.", "g......g", "g......g", ".g....g.", "..g..g..", "...gg..."],
  settings: ["...gg...", ".gggggg.", ".gg..gg.", "gg....gg", "gg....gg", ".gg..gg.", ".gggggg.", "...gg..."],
  feed: ["........", "..g.....", "..g..g..", ".g.g.g..", "gg.g.ggg", "...gg...", "....g...", "........"],
};

export type Glyph = keyof typeof glyphs;

export function PixelIcon({ name, active = true, size = 16 }: { name: Glyph; active?: boolean; size?: number }) {
  return <PxlKitIcon decorative size={size} className="shrink-0" icon={{
    name, size: 8, category: "opengit", tags: [], grid: glyphs[name],
    palette: { g: active ? "#93fa97" : "#95aa9f" },
  }} />;
}
