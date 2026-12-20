/**
 * [INPUT]: 演示用户名称。
 * [OUTPUT]: 当前语言的 OpenGit 字标和无外部依赖的像素头像。
 * [POS]: 顶栏、活动和认证页面共用的品牌图形。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { useTranslations } from "next-intl";
import Link from "next/link";

export function Brand() {
  const t = useTranslations("workspace");
  return <Link href="/" aria-label={t("opengit_home")} className="inline-flex items-center gap-2.5 font-pixel text-[28px] font-semibold tracking-tight text-primary">
    <svg viewBox="0 0 32 32" className="size-8" shapeRendering="crispEdges" aria-hidden>
      <path fill="currentColor" d="M4 0h24v4h4v24h-4v4H4v-4H0V4h4z"/>
      <path fill="#0a130e" d="M6 7h4v4h4v4h4v3h-4v4h-4v4H6v-5h4v-3h3v-3h-3v-3H6zm11 15h10v4H17z"/>
    </svg>
    OpenGit
  </Link>;
}

const palettes: Record<string, string[]> = {
  alice: ["#84c29d", "#523933", "#d68b63", "#ffc997", "#29565a"],
  mika: ["#99bfea", "#171d37", "#394066", "#ffe0ba", "#624d97"],
  jules: ["#ecba71", "#632a29", "#b55735", "#ffc298", "#2e6556"],
};
const portrait = [
  "000111111000", "001122222100", "011222222210", "012221112210",
  "011213333110", "011333333310", "011331331310", "011333333310",
  "001133233100", "000413331400", "004441314440", "044444144444",
];

export function Avatar({ name }: { name: string }) {
  const palette = palettes[name] ?? palettes.alice;
  return <svg viewBox="0 0 12 12" shapeRendering="crispEdges" className="size-8" aria-hidden>
    {palette.map((fill, i) => <path key={fill} fill={fill} d={portrait.map((row, y) =>
      Array.from(row, (cell, x) => Number(cell) === i ? "M" + x + " " + y + "h1v1h-1z" : "").join("")
    ).join("")} />)}
  </svg>;
}
