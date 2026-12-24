/**
 * [INPUT]: OpenGit 像素提示符标志、当前语言与用户或 Git 作者名称。
 * [OUTPUT]: 品牌图形、登录页终端 logo 区域、带本地化名称的首页链接和按账号生成的像素头像。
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

export { Avatar } from "./account/avatar";
