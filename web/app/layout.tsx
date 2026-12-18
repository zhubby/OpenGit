/**
 * [INPUT]: 页面路由与本地字体资源。
 * [OUTPUT]: PxlKit 像素主题、语言、标题和终端字体的 HTML 文档。
 * [POS]: Web 根布局。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { Metadata } from "next";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-600.css";
import "@fontsource/pixelify-sans/latin-600.css";
import "./globals.css";
import { PxlKitProvider } from "@/components/pxlkit";

export const metadata: Metadata = {
  title: { default: "Workspace · OpenGit", template: "%s · OpenGit" },
  description: "Explore the OpenGit workspace with local demo data.",
};
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body className="crt-scanlines"><PxlKitProvider>{children}</PxlKitProvider></body></html>;
}
