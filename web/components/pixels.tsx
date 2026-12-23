/**
 * [INPUT]: OpenGit 像素提示符标志、当前语言与用户或 Git 作者名称。
 * [OUTPUT]: 品牌图形、登录页终端 logo 区域、带本地化名称的首页链接和像素头像。
 * [POS]: 顶栏、页脚、个人设置与认证页面共用的图形。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { useTranslations } from "next-intl";
import Image from "next/image";
import Link from "next/link";

export function BrandMark({ size = 32 }: { size?: number }) {
  return <Image src="/brand/opengit-logo.svg" alt="" width={size} height={size} unoptimized loading="eager" className="shrink-0" />;
}

export function Brand({ compact = false }: { compact?: boolean } = {}) {
  const t = useTranslations("home");
  return <Link href="/" aria-label={t("opengit_home")} className={`global-brand inline-flex items-center gap-1.5 font-pixel font-semibold tracking-tight text-primary ${compact ? "global-brand--compact" : ""}`}>
    <BrandMark size={compact ? 26 : 32} />
    <span>OpenGit</span>
  </Link>;
}

export function LoginBrand() {
  const t = useTranslations("home");
  return <Link href="/" aria-label={t("opengit_home")} className="login-brand-region">
    <span className="login-brand-prompt" aria-hidden="true">&gt;_</span>
    <span className="login-brand-name">OpenGit</span>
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
  const palette = Object.hasOwn(palettes, name) ? palettes[name] : palettes.alice;
  return <svg viewBox="0 0 12 12" shapeRendering="crispEdges" className="size-8" aria-hidden>
    {palette.map((fill, i) => <path key={fill} fill={fill} d={portrait.map((row, y) =>
      Array.from(row, (cell, x) => Number(cell) === i ? "M" + x + " " + y + "h1v1h-1z" : "").join("")
    ).join("")} />)}
  </svg>;
}
