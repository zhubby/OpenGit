/**
 * [INPUT]: 当前账号、可见仓库、开放 Issue 和未读通知计数，以及新建、导入和收件箱入口。
 * [OUTPUT]: 按当前语言和账号显示的终端欢迎栏、快捷操作、像素山景与一次性星光。
 * [POS]: 个人主页摘要，终端提示符使用主目录，插图不承载业务信息。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { ArrowRight, Download, Plus } from "lucide-react";
import { useDemo } from "./demo-state";
import { PixelSky } from "./react-bits/pixel-sky";
import { Button } from "./ui/button";

export function HomeBanner({ repoCount, issueCount, login = "alice", display = "Alice" }: { repoCount: number; issueCount: number; login?: string; display?: string }) {
  const t = useTranslations("home");
  const { unread } = useDemo();
  const stats = [
    { label: t("repos"), count: repoCount, href: "/repos" },
    { label: t("open_issues"), count: issueCount, href: "#issues" },
    { label: t("unread"), count: unread.length, href: "/notifications" },
  ];
  return (
    <section className="home-banner panel relative mb-6 isolate overflow-hidden" aria-label={t("home_summary")}>
      <PixelSky />
      <div className="relative z-10 px-5 py-6 sm:px-8 sm:py-8">
        <p className="break-all text-xs tracking-[.12em] text-primary">{login}@opengit <span className="text-muted-foreground">~</span> $</p>
        <h1 className="my-3 font-pixel text-[clamp(1.95rem,4.2vw,3.6rem)] leading-[1.08] font-semibold tracking-tight">
          {t("welcome_back")} <span className="break-words text-primary">{display}</span><span aria-hidden className="text-primary">_</span>
        </h1>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs sm:gap-x-5 sm:text-sm">
          {stats.map(({ href, count, label }) => (
            <Link key={href} href={href} className="group flex items-baseline gap-1.5 text-muted-foreground hover:text-foreground">
              <strong className="text-foreground group-hover:text-primary">{count}</strong>{" "}{label}
            </Link>
          ))}
        </div>
        <div className="mt-5 flex flex-wrap gap-2">
          <Button asChild size="sm"><Link href="/repos/new"><Plus size={14} aria-hidden />{t("new_repository")}</Link></Button>
          <Button asChild size="sm" variant="outline"><Link href="/repos/import"><Download size={14} aria-hidden />{t("import_repository")}</Link></Button>
          <Link href="/notifications" className="terminal-link inline-flex items-center gap-1 px-2 text-xs">{t("view_inbox")} <ArrowRight size={14} aria-hidden /></Link>
        </div>
      </div>
    </section>
  );
}
