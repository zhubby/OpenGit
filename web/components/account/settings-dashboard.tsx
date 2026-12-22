/**
 * [INPUT]: 当前设置页、账号公开名称与页面内容。
 * [OUTPUT]: 个人设置的账号概览、分区导航、个人主页返回链接与响应式操作区。
 * [POS]: 设置、安全、个人 SSH 密钥和第三方凭证页共用的服务端外壳，各页面独立校验会话。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, ChevronRight, KeyRound, LayoutDashboard, ShieldCheck, SquareTerminal, Terminal } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Avatar, Brand } from "@/components/pixels";
import type { Session } from "@/lib/auth/session";
import { liveProfile } from "@/lib/admin/access";

type SettingsPage = "preferences" | "security" | "ssh" | "credentials" | "audit";

export async function SettingsDashboard({ active, login, display, children, session, admin: adminOverride }: {
  active: SettingsPage;
  login?: string;
  display?: string;
  children: ReactNode;
  session?: Session;
  admin?: boolean;
}) {
  const t = await getTranslations("account");
  const common = await getTranslations("common");
  const imports = await getTranslations("imports");
  const titles = { preferences: t("preferences"), security: t("security"), ssh: t("ssh.title"), credentials: imports("credentials"), audit: common("audit") };
  const admin = adminOverride ?? (session ? (await liveProfile(session)).admin : false);
  const links = [
    { href: "/account/preferences", label: t("overview"), icon: LayoutDashboard, current: active === "preferences" },
    ...(login ? [
      { href: "/account/security", label: titles.security, icon: ShieldCheck, current: active === "security" },
      { href: "/account/ssh-keys", label: titles.ssh, icon: SquareTerminal, current: active === "ssh" },
      { href: "/account/credentials", label: titles.credentials, icon: KeyRound, current: active === "credentials" },
      ...(admin ? [{ href: "/account/audit", label: titles.audit, icon: ShieldCheck, current: active === "audit" }] : []),
    ] : [{ href: "/activate", label: common("activate"), icon: Terminal, current: false }]),
  ];

  return <div className="crt-grid min-h-screen">
    <header className="border-b border-border bg-[#0d1412]">
      <div className="frame flex min-h-16 items-center justify-between gap-3">
        <Brand />
        <Link href="/" prefetch={false} className="flex min-h-11 items-center gap-2 text-xs text-muted-foreground transition-colors hover:text-primary sm:text-sm">
          <ArrowLeft size={16} aria-hidden />
          <span className="hidden sm:inline">{common("back")}</span>
          <span className="sm:hidden">{common("home")}</span>
        </Link>
      </div>
    </header>
    <main className="frame boot grid max-w-[1100px] items-start gap-6 py-6 md:grid-cols-[15rem_minmax(0,1fr)] md:py-10 lg:grid-cols-[17rem_minmax(0,1fr)] lg:gap-10">
      <aside className="panel">
        <div className="relative isolate flex min-w-0 items-center gap-3 p-4 md:block md:px-5 md:pb-5 md:pt-16">
          <div aria-hidden className="absolute inset-x-0 top-0 -z-10 hidden h-24 border-b border-border bg-[url('/ridge.svg')] bg-cover bg-[position:78%_center] md:block" />
          <div className="w-fit shrink-0 border-4 border-card bg-card [&_svg]:size-11 md:mb-3 md:[&_svg]:size-16">
            <Avatar name={login ?? "alice"} />
          </div>
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <p className="text-xl font-semibold leading-tight">{display || login || "Alice"}</p>
            <p className="mt-1.5 text-xs leading-5 text-muted-foreground">{login ? t("signedIn", { login }) : common("demoAccount")}</p>
          </div>
        </div>
        <nav aria-label={t("navigation")} className={`grid grid-cols-2 gap-1 border-t border-border p-1.5 ${login ? "sm:grid-cols-4" : ""} md:grid-cols-1 md:p-2`}>
          {links.map(({ href, label, icon: Icon, current }) => (
            <Link key={href} href={href} aria-current={current ? "page" : undefined} prefetch={false}
              className="group flex min-h-11 min-w-0 items-center gap-2 border-l-2 border-transparent px-2 py-2 text-xs leading-4 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground aria-[current]:border-primary aria-[current]:bg-muted aria-[current]:text-primary md:gap-3 md:px-3 md:text-[13px]">
              <Icon size={16} className="shrink-0" aria-hidden />
              {label}
              {current && <ChevronRight size={15} className="ml-auto hidden shrink-0 md:block" aria-hidden />}
            </Link>
          ))}
        </nav>
      </aside>
      <div className="min-w-0 space-y-5">
        <h1 className="font-pixel text-3xl font-semibold leading-tight tracking-tight sm:text-4xl">{titles[active]}</h1>
        {children}
      </div>
    </main>
  </div>;
}
