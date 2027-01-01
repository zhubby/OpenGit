/**
 * [INPUT]: 页面内容、当前路由、已复核管理员权限的账户和共享未读通知状态。
 * [OUTPUT]: 共享顶栏与页脚，展示与 Core 同步校验的应用版本、界面致谢、开发者署名和 GitHub 仓库链接。
 * [POS]: Web 共享外壳，管理入口的服务端授权由管理页面和 BFF 独立执行。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useTranslations } from "next-intl";
import { type ReactNode } from "react";
import type { Repo } from "@/lib/fixtures";
import type { ReleaseLink } from "@/lib/releases";
import { useDemo } from "./demo-state";
import { BrandMark } from "./pixels";
import { PxlBadge } from "./pxlkit";
import { GlobalTopBar } from "./global-top-bar";

export function TerminalFrame({ children, releases, searchRepos, account = { login: "alice", display: "Demo account", demo: true, admin: true } }: { children: ReactNode; releases: ReleaseLink[]; searchRepos?: Repo[]; account?: { login: string; display: string; demo: boolean; admin: boolean } }) {
  const t = useTranslations("common");
  const { unread } = useDemo();
  return (
    <div className="crt-grid flex min-h-screen flex-col">
      <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:z-50 focus:bg-background focus:p-3">{t("skip")}</a>
      <GlobalTopBar releases={releases} searchRepos={searchRepos} account={account} unread={unread.length} />
      <main id="main-content" tabIndex={-1} className="frame boot min-w-0 flex-1 py-6 sm:py-8">{children}</main>
      <footer className="border-t border-border bg-background">
        <div className="frame flex flex-wrap items-center justify-between gap-3 py-4 text-xs text-muted-foreground">
          <span className="flex items-center gap-2"><BrandMark size={16} />OpenGit 1.18.6</span>
          <a href="https://github.com/joangeldelarosa/pxlkit" className="hover:text-primary">{t("uiCredit")}</a>
          <span className="inline-flex items-center gap-2">
            <a href="https://github.com/zhubby" target="_blank" rel="noopener noreferrer" className="hover:text-primary">
              {t("developerCredit", { name: "@zhubby" })}
            </a>
            <span aria-hidden="true">·</span>
            <a href="https://github.com/zhubby/OpenGit" target="_blank" rel="noopener noreferrer" className="hover:text-primary">
              GitHub <span aria-hidden="true">↗</span>
            </a>
          </span>
        </div>
      </footer>
    </div>
  );
}

export function Eyebrow({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return <div className="section-label mb-4 flex flex-wrap items-center justify-between gap-2"><span>{children}</span>{right}</div>;
}

export function StatusLine({ tone = "green", children }: { tone?: "green" | "amber" | "red" | "blue"; children: ReactNode }) {
  const pxTone = tone === "amber" ? "gold" : tone === "red" ? "red" : tone === "blue" ? "cyan" : "green";
  return <div role="status" className="flex items-center gap-2 text-xs" style={{ color: "var(--" + tone + ")" }}>
    <PxlBadge tone={pxTone}>{children}</PxlBadge>
  </div>;
}

export function SectionTitle({ kicker, title, detail }: { kicker?: string; title: string; detail?: string }) {
  return <div className="mb-6">
    {kicker && <div className="mb-2 text-xs tracking-widest text-primary">{kicker}</div>}
    <h1 className="font-pixel text-4xl font-semibold sm:text-5xl">{title}</h1>
    {detail && <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">{detail}</p>}
  </div>;
}
