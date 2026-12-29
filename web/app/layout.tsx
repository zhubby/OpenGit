/**
 * [INPUT]: 页面路由、OpenGit 提示符标志的 SVG 和两种尺寸的 PNG、本地字体资源。
 * [OUTPUT]: 全站导航进度、顶部即时通知、PxlKit 像素主题、语言、个人主页默认标题、浏览器图标和终端字体的 HTML 文档。
 * [POS]: Web 根布局。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { Metadata } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getTranslations } from "next-intl/server";
import "./globals.css";
import { NavigationProgress } from "@/components/navigation-progress";
import { NotifyHost } from "@/components/ui/notify";
import { PxlKitProvider } from "@/components/pxlkit";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("common");
  return {
    title: { default: `${t("home")} · OpenGit`, template: "%s · OpenGit" },
    description: "OpenGit",
    icons: {
      icon: [
        { url: "/brand/opengit-logo-64.png", type: "image/png", sizes: "64x64" },
        { url: "/brand/opengit-logo-128.png", type: "image/png", sizes: "128x128" },
        { url: "/brand/opengit-logo.svg", type: "image/svg+xml", sizes: "any" },
      ],
    },
  };
}
export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const locale = await getLocale();
  return <html lang={locale}><body className="crt-scanlines">
    <NextIntlClientProvider>
      <NavigationProgress />
      <NotifyHost />
      <PxlKitProvider>{children}</PxlKitProvider>
    </NextIntlClientProvider>
  </body></html>;
}
