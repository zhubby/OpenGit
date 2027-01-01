/**
 * [INPUT]: 当前路由、搜索数据、账户摘要和共享未读数量。
 * [OUTPUT]: 统一高度的顶栏、品牌、可展开搜索、新建组织和仓库入口，以及含登录用户文档入口的账户菜单。
 * [POS]: 应用与个人设置共用的顶层导航，由应用布局统一提供。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { usePathname } from "next/navigation";
import { BookOpen, Building2, ChevronDown, LogIn, LogOut, PlugZap, Plus, Settings2, ShieldCheck, Star, Terminal } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import type { Repo } from "@/lib/fixtures";
import type { ReleaseLink } from "@/lib/releases";
import { CommandBar } from "./command-bar";
import { Avatar, Brand } from "./pixels";
import { LogoutButton } from "./logout-button";
import { NotificationPopover } from "./notification-popover";

type TopBarAccount = { login: string; display: string; demo: boolean; admin: boolean };

function HeaderMenu({ children }: { children: ReactNode }) {
  const menu = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    const root = menu.current;
    if (!root) return;
    const element = root;
    function dismissOutside(event: Event) {
      if (element.open && event.target instanceof Node && !element.contains(event.target)) element.open = false;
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

function AppActions({ account, unread, path, releases, searchRepos }: { account: TopBarAccount; unread: number; path: string; releases: ReleaseLink[]; searchRepos?: Repo[] }) {
  const t = useTranslations("common");
  const notificationsActive = path === "/notifications" || path.startsWith("/notifications/");
  return <div className="global-top-bar__actions">
    <div className="global-top-bar__search"><CommandBar key={path} releases={releases} remoteRepos={searchRepos} admin={account.admin} /></div>
    <NotificationPopover unread={unread} active={notificationsActive} />
    <HeaderMenu key={`${path}-create`}>
      <summary aria-label={t("createMenu")} className="global-top-bar__icon-button cursor-pointer list-none text-muted-foreground hover:bg-muted hover:text-foreground group-open:border-primary group-open:text-primary">
        <Plus size={18} aria-hidden />
      </summary>
      <div className="panel absolute right-0 z-40 mt-2 w-52 p-2 text-[13px] shadow-2xl">
        <p className="border-b border-border p-2 text-muted-foreground">{t("createMenu")}</p>
        <Link className="flex items-center gap-2 p-2 hover:bg-muted" href="/organizations/new"><Building2 size={15} aria-hidden />{t("newOrganization")}</Link>
        <Link className="flex items-center gap-2 p-2 hover:bg-muted" href="/new"><Terminal size={15} aria-hidden />{t("newRepository")}</Link>
      </div>
    </HeaderMenu>
    <HeaderMenu key={path}>
      <summary aria-label={t("account", { login: account.login })} aria-haspopup="menu" className="global-top-bar__account-trigger cursor-pointer list-none text-sm">
        <Avatar name={account.login} /><ChevronDown size={14} className="text-muted-foreground group-open:rotate-180" aria-hidden />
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
          <Link className="flex min-h-10 items-center gap-3 px-3 py-2 hover:bg-muted focus:bg-muted" href="/stars" role="menuitem" aria-current={path === "/stars" ? "page" : undefined}><Star size={16} className="text-[var(--amber)]" aria-hidden /><span>{t("stars")}</span></Link>
          <Link className="flex min-h-10 items-center gap-3 px-3 py-2 hover:bg-muted focus:bg-muted" href="/account/preferences" role="menuitem"><Settings2 size={16} className="text-primary" aria-hidden /><span>{t("preferences")}</span></Link>
          {!account.demo && (
            // eslint-disable-next-line @next/next/no-html-link-for-pages -- mdBook 返回完整 HTML，需由浏览器整页加载。
            <a className="flex min-h-10 items-center gap-3 px-3 py-2 hover:bg-muted focus:bg-muted" href="/docs/index.html" role="menuitem">
              <BookOpen size={16} className="text-primary" aria-hidden /><span>{t("documentation")}</span>
            </a>
          )}
          {account.admin && <Link className="flex min-h-10 items-center gap-3 px-3 py-2 hover:bg-muted focus:bg-muted" href="/admin/health" role="menuitem"><ShieldCheck size={16} className="text-primary" aria-hidden /><span>{t("admin")}</span></Link>}
          {account.demo ? <>
            <Link className="flex min-h-10 items-center gap-3 px-3 py-2 hover:bg-muted focus:bg-muted" href="/login" role="menuitem"><LogIn size={16} className="text-muted-foreground" aria-hidden /><span>{t("loginPreview")}</span></Link>
            <Link className="flex min-h-10 items-center gap-3 px-3 py-2 hover:bg-muted focus:bg-muted" href="/activate" role="menuitem"><PlugZap size={16} className="text-muted-foreground" aria-hidden /><span>{t("activate")}</span></Link>
          </> : <div className="border-t border-border pt-1"><div className="flex min-h-10 items-center gap-3 px-3 py-2"><LogOut size={16} className="text-muted-foreground" aria-hidden /><LogoutButton /></div></div>}
        </div>
      </div>
    </HeaderMenu>
  </div>;
}

export function GlobalTopBar({
  releases = [],
  searchRepos,
  account = { login: "alice", display: "Demo account", demo: true, admin: true },
  unread = 0,
}: {
  releases?: ReleaseLink[];
  searchRepos?: Repo[];
  account?: TopBarAccount;
  unread?: number;
}) {
  const path = usePathname();
  return <header className="global-top-bar border-b border-border bg-[#0d1412]">
    <div className="frame global-top-bar__inner">
      <Brand compact />
      <AppActions account={account} unread={unread} path={path} releases={releases} searchRepos={searchRepos} />
    </div>
  </header>;
}
