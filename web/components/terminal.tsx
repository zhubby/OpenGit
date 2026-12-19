/**
 * [INPUT]: 页面内容、当前路由和演示账户的通知状态。
 * [OUTPUT]: 像素主导航、跨资源搜索、账户安全入口、正文区域与终端状态栏。
 * [POS]: Web 所有工作区页面共用的外壳与标题。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { PixelIcon } from "./pixel-icons";
import { ChevronDown, Terminal } from "lucide-react";
import type { ReactNode } from "react";
import type { ReleaseLink } from "@/lib/releases";
import { CommandBar } from "./command-bar";
import { useDemo } from "./demo-state";
import { Avatar, Brand } from "./pixels";
import { PxlBadge } from "./pxlkit";
import { LogoutButton } from "./logout-button";

const primaryLinks = [
  { label: "Workspace", short: "Home", href: "/", icon: "home" },
  { label: "Repositories", short: "Repos", href: "/repos", icon: "repo" },
  { label: "Notifications", short: "Inbox", href: "/notifications", icon: "inbox" },
  { label: "Organizations", short: "Orgs", href: "/orgs", icon: "org" },
  { label: "Admin", short: "Admin", href: "/admin/health", icon: "server" },
] as const;

export function TerminalFrame({ children, releases, account = { login: "alice", display: "Demo account", demo: true } }: { children: ReactNode; releases: ReleaseLink[]; account?: { login: string; display: string; demo: boolean } }) {
  const path = usePathname();
  const { unread } = useDemo();
  return (
    <div className="crt-grid flex min-h-screen flex-col">
      <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:z-50 focus:bg-background focus:p-3">Skip to content</a>
      <header className="border-b border-border bg-[#0d1412]">
        <div className="frame flex flex-wrap items-center justify-between gap-x-5 gap-y-3 pt-3 xl:flex-nowrap xl:gap-x-6 xl:pt-0">
          <Brand />
          <nav aria-label="Primary navigation" className="order-3 flex w-full justify-between gap-1 xl:order-none xl:w-auto xl:gap-5">
            {primaryLinks.map(({ label, short, href, icon }) => {
              const active = path === href || (href !== "/" && path.startsWith(href + "/")) || (icon === "server" && path === "/admin/audit");
              return (
                <Link key={href} href={href} aria-current={active ? "page" : undefined}
                  aria-label={label + (icon === "inbox" && unread.length ? " " + unread.length : "")}
                  className="flex h-14 flex-col items-center justify-center gap-1 sm:flex-row sm:h-11 border-b-2 border-transparent text-[11px] text-muted-foreground hover:text-foreground aria-[current]:border-primary aria-[current]:text-primary sm:gap-2 sm:text-[13px] xl:h-[72px]">
                  <PixelIcon name={icon} active={active} />
                  <span className="inline-flex items-center gap-1"><span className="sm:hidden">{short}</span><span className="hidden sm:inline">{label}</span>
                  {href === "/notifications" && unread.length > 0 && (
                    <span className="bg-[#2b4129] px-1.5 text-[11px] font-semibold text-primary">{unread.length}</span>
                  )}</span>
                </Link>
              );
            })}
          </nav>
          <div className="order-2 flex w-full min-w-0 md:order-none md:ml-auto md:w-auto md:max-w-md md:flex-1 xl:order-2 xl:max-w-[320px]">
            <CommandBar key={path} releases={releases} />
          </div>
          <div className="order-1 flex items-center gap-4 xl:order-3">
            <PxlBadge tone={account.demo ? "gold" : "green"}>{account.demo ? "DEMO" : "LIVE"}</PxlBadge>
            <details key={path} className="group relative" onKeyDown={e => {
              if (e.key === "Escape") {
                e.currentTarget.open = false;
                e.currentTarget.querySelector("summary")?.focus();
              }
            }} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}>
              <summary aria-label={`${account.login} account`} className="flex cursor-pointer list-none items-center gap-2 text-sm">
                <Avatar name={account.login} /><ChevronDown size={15} className="text-muted-foreground group-open:rotate-180" aria-hidden />
              </summary>
              <div className="panel absolute right-0 z-40 mt-2 w-48 p-2 text-[13px] shadow-2xl">
                <p className="border-b border-border p-2 text-muted-foreground">{account.login} · {account.display}</p>
                {account.demo ? <><Link className="block p-2 hover:bg-muted" href="/login">Login preview</Link><Link className="block p-2 hover:bg-muted" href="/activate">Activate with og</Link></> : <><Link className="block p-2 hover:bg-muted" href="/account/security">Account security</Link><LogoutButton /></>}
                <Link className="block p-2 hover:bg-muted" href="/admin/audit">Audit log</Link>
              </div>
            </details>
          </div>
        </div>
      </header>
      <main id="main-content" tabIndex={-1} className="frame boot min-w-0 flex-1 py-6 sm:py-8">{children}</main>
      <footer className="border-t border-border bg-background">
        <div className="frame flex flex-wrap items-center justify-between gap-3 py-4 text-xs text-muted-foreground">
          <span className="flex items-center gap-2"><Terminal size={16} className="text-primary" aria-hidden />OpenGit 1.7.0-dev</span>
          <a href="https://github.com/joangeldelarosa/pxlkit" className="hover:text-primary">UI by PxlKit ↗</a>
          <Link href="/login" className="hover:text-primary">Local demo · Login ↗</Link>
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
