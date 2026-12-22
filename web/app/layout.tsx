/**
 * [INPUT]: 页面路由与本地字体资源。
 * [OUTPUT]: 全站导航进度、PxlKit 像素主题、语言、标题和终端字体的 HTML 文档。
 * [POS]: Web 根布局。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { Metadata } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getTranslations } from "next-intl/server";
import "./globals.css";
import { NavigationProgress } from "@/components/navigation-progress";
import { PxlKitProvider } from "@/components/pxlkit";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("common");
  return { title: { default: `${t("workspace")} · OpenGit`, template: "%s · OpenGit" }, description: "OpenGit" };
}
export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const locale = await getLocale();
  return <html lang={locale}><body className="crt-scanlines">
    <NextIntlClientProvider>
      <NavigationProgress />
      <PxlKitProvider>{children}</PxlKitProvider>
    </NextIntlClientProvider>
  </body></html>;
}
