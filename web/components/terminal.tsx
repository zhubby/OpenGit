/**
 * [INPUT]: 页面内容、当前路由、已复核管理员权限的账户和共享未读通知状态。
 * [OUTPUT]: 标志返回个人主页，导航提供探索和授权管理入口，账户菜单提供星标仓库和个人设置。
 * [POS]: Web 共享外壳，管理入口的服务端授权由管理页面和 BFF 独立执行。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { usePathname } from "next/navigation";
import { PixelIcon } from "./pixel-icons";
import { Bell, Building2, ChevronDown, LogIn, LogOut, PlugZap, Plus, Settings2, ShieldCheck, Star, Terminal } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import type { Repo } from "@/lib/fixtures";
import type { ReleaseLink } from "@/lib/releases";
import { CommandBar } from "./command-bar";
import { useDemo } from "./demo-state";
import { Avatar, Brand, BrandMark } from "./pixels";
import { PxlBadge } from "./pxlkit";
import { LogoutButton } from "./logout-button";

const primaryLinks = [
  { label: "explore", href: "/repos", icon: "repo" },
] as const;

function HeaderMenu({ children }: { children: ReactNode }) {
  const menu = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    const root = menu.current;
    if (!root) return;
    // WebKit 点击链接时会先让 summary 失焦，且没有下一个焦点。只在菜单外按下或聚焦时收起。
    function dismissOutside(event: Event) {
      if (root?.open && event.target instanceof Node && !root.contains(event.target)) root.open = false;
    }
    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("focusin", dismissOutside, true);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside, true);
    };
  }, []);

  return <details ref={menu} className="group relative select-none" onKeyDown={event => {
    if (event.key === "Escape" && event.currentTarget.open) {
      event.currentTarget.open = false;
      event.currentTarget.querySelector("summary")?.focus();
    }
  }}>{children}</details>;
}

export function TerminalFrame({ children, releases, searchRepos, account = { login: "alice", display: "Demo account", demo: true, admin: true } }: { children: ReactNode; releases: ReleaseLink[]; searchRepos?: Repo[]; account?: { login: string; display: string; demo: boolean; admin: boolean } }) {
  const t = useTranslations("common");
  const path = usePathname();
  const { unread } = useDemo();
  const notificationsActive = path === "/notifications" || path.startsWith("/notifications/");
  return (
    <div className="crt-grid flex min-h-screen flex-col">
      <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:z-50 focus:bg-background focus:p-3">{t("skip")}</a>
      <header className="border-b border-border bg-[#0d1412]">
        <div className="frame flex flex-wrap items-center justify-between gap-x-0 gap-y-3 pt-3 sm:gap-x-5 xl:flex-nowrap xl:gap-x-6 xl:pt-0">
          <Brand />
          <nav aria-label={t("navigation")} className="order-3 flex w-full gap-5 xl:order-none xl:w-auto">
            {primaryLinks.map(({ label, href, icon }) => {
              const active = path === href || path.startsWith(href + "/");
              const NavigationLink = Link;
              return (
                <NavigationLink key={href} href={href} aria-current={active ? "page" : undefined}
                  aria-label={t(label)}
                  className="flex h-11 items-center justify-center gap-2 border-b-2 border-transparent text-[13px] text-muted-foreground hover:text-foreground aria-[current]:border-primary aria-[current]:text-primary xl:h-[72px]">
                  <PixelIcon name={icon} active={active} />
                  <span>{t(label)}</span>
                </NavigationLink>
              );
            })}
          </nav>
          <div className="order-2 flex w-full min-w-0 md:order-none md:ml-auto md:w-auto md:max-w-md md:flex-1 xl:order-2 xl:max-w-[320px]">
            <CommandBar key={path} releases={releases} remoteRepos={searchRepos} admin={account.admin} />
          </div>
          <div className="order-1 ml-auto flex shrink-0 items-center gap-2 sm:gap-4 md:ml-0 xl:order-3">
            <Link href="/notifications" aria-label={unread.length ? t("notificationsCount", { count: unread.length }) : t("notifications")}
              aria-current={notificationsActive ? "page" : undefined}
              title={unread.length ? t("unread", { count: unread.length }) : t("notifications")}
              className="relative inline-flex size-11 shrink-0 items-center justify-center border border-transparent text-muted-foreground hover:bg-muted hover:text-foreground aria-[current]:border-primary aria-[current]:text-primary">
              <Bell size={20} aria-hidden />
              {unread.length > 0 && <span aria-hidden className="absolute right-0 top-0 flex h-4 min-w-4 items-center justify-center bg-primary px-1 text-[10px] font-semibold leading-none text-primary-foreground">{unread.length > 99 ? "99+" : unread.length}</span>}
            </Link>
            <HeaderMenu key={`${path}-create`}>
              <summary aria-label={t("createMenu")} className="flex size-11 cursor-pointer list-none items-center justify-center border border-transparent text-muted-foreground hover:bg-muted hover:text-foreground group-open:border-primary group-open:text-primary">
                <Plus size={20} aria-hidden />
              </summary>
              <div className="panel absolute right-0 z-40 mt-2 w-52 p-2 text-[13px] shadow-2xl">
                <p className="border-b border-border p-2 text-muted-foreground">{t("createMenu")}</p>
                <Link className="flex items-center gap-2 p-2 hover:bg-muted" href="/orgs/new"><Building2 size={15} aria-hidden />{t("newOrganization")}</Link>
                <Link className="flex items-center gap-2 p-2 hover:bg-muted" href="/repos/new"><Terminal size={15} aria-hidden />{t("newRepository")}</Link>
              </div>
            </HeaderMenu>
            <HeaderMenu key={path}>
              <summary aria-label={t("account", { login: account.login })} aria-haspopup="menu" className="flex cursor-pointer list-none items-center gap-2 text-sm">
                <Avatar name={account.login} /><ChevronDown size={15} className="text-muted-foreground group-open:rotate-180" aria-hidden />
              </summary>
              <div className="panel absolute right-0 z-40 mt-2 w-64 overflow-hidden p-0 text-[13px] shadow-2xl" role="menu">
                <div className="border-b border-border bg-[#14201b] px-3 py-3">
                  <div className="flex items-center gap-3">
                    <Avatar name={account.login} />
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-foreground">{account.login}</p>
                      <p className="truncate text-xs text-muted-foreground">{account.demo ? t("demoAccount") : account.display}</p>
                    </div>
                  </div>
                </div>
                <div className="grid gap-1 p-2">
                  <Link className="flex min-h-11 items-center gap-3 px-3 py-2 hover:bg-muted focus:bg-muted" href="/stars" role="menuitem" aria-current={path === "/stars" ? "page" : undefined}>
                    <Star size={16} className="text-[var(--amber)]" aria-hidden />
                    <span>{t("stars")}</span>
                  </Link>
                  <Link className="flex min-h-11 items-center gap-3 px-3 py-2 hover:bg-muted focus:bg-muted" href="/account/preferences" role="menuitem">
                    <Settings2 size={16} className="text-primary" aria-hidden />
                    <span>{t("preferences")}</span>
                  </Link>
                  {account.admin && <Link className="flex min-h-11 items-center gap-3 px-3 py-2 hover:bg-muted focus:bg-muted" href="/admin/health" role="menuitem">
                    <ShieldCheck size={16} className="text-primary" aria-hidden />
                    <span>{t("admin")}</span>
                  </Link>}
                  {account.demo ? <>
                    <Link className="flex min-h-11 items-center gap-3 px-3 py-2 hover:bg-muted focus:bg-muted" href="/login" role="menuitem">
                      <LogIn size={16} className="text-muted-foreground" aria-hidden />
                      <span>{t("loginPreview")}</span>
                    </Link>
                    <Link className="flex min-h-11 items-center gap-3 px-3 py-2 hover:bg-muted focus:bg-muted" href="/activate" role="menuitem">
                      <PlugZap size={16} className="text-muted-foreground" aria-hidden />
                      <span>{t("activate")}</span>
                    </Link>
                  </> : <div className="border-t border-border pt-1"><div className="flex min-h-11 items-center gap-3 px-3 py-2"><LogOut size={16} className="text-muted-foreground" aria-hidden /><LogoutButton /></div></div>}
                </div>
              </div>
            </HeaderMenu>
          </div>
        </div>
      </header>
      <main id="main-content" tabIndex={-1} className="frame boot min-w-0 flex-1 py-6 sm:py-8">{children}</main>
      <footer className="border-t border-border bg-background">
        <div className="frame flex flex-wrap items-center justify-between gap-3 py-4 text-xs text-muted-foreground">
          <span className="flex items-center gap-2"><BrandMark size={16} />OpenGit 1.7.0-dev</span>
          <a href="https://github.com/joangeldelarosa/pxlkit" className="hover:text-primary">{t("uiCredit")}</a>
          <Link href="/login" className="hover:text-primary">{t("demoLogin")}</Link>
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

export function SectionTitle({ kicker, title, detail }: { kicker: string; title: string; detail?: string }) {
  return <div className="mb-6">
    <div className="mb-2 text-xs tracking-widest text-primary">{kicker}</div>
    <h1 className="font-pixel text-4xl font-semibold sm:text-5xl">{title}</h1>
    {detail && <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">{detail}</p>}
  </div>;
}
