/**
 * [INPUT]: 当前设置页、账号公开名称、实时账户权限与页面内容。
 * [OUTPUT]: 个人资料、界面、通知、安全和访问令牌设置的双语分区导航与标题。
 * [POS]: 应用共享顶栏下的设置页面，每个页面独立校验会话。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { ReactNode } from "react";
import Link from "next/link";
import { Bell, ChevronRight, KeyRound, Monitor, ShieldCheck, SquareTerminal, Terminal, UserRound, Key } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Avatar } from "@/components/pixels";
import type { Session } from "@/lib/auth/session";
import { liveProfile } from "@/lib/admin/access";

type SettingsPage = "profile" | "interface" | "notifications" | "security" | "ssh" | "credentials" | "tokens" | "audit";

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
  const titles = {
    profile: t("profile"), interface: t("interface"), notifications: common("notifications"),
    security: t("security"), ssh: t("ssh.title"), credentials: imports("credentials"), tokens: t("tokensTitle"), audit: common("audit"),
  };
  const admin = adminOverride ?? (session ? (await liveProfile(session)).admin : false);
  const links = [
    { href: "/account/preferences", label: titles.profile, icon: UserRound, current: active === "profile" },
    { href: "/account/interface", label: titles.interface, icon: Monitor, current: active === "interface" },
    { href: "/account/notifications", label: titles.notifications, icon: Bell, current: active === "notifications" },
    ...(session ? [
      { href: "/account/security", label: titles.security, icon: ShieldCheck, current: active === "security" },
      { href: "/account/ssh-keys", label: titles.ssh, icon: SquareTerminal, current: active === "ssh" },
      { href: "/account/credentials", label: titles.credentials, icon: KeyRound, current: active === "credentials" },
      { href: "/account/tokens", label: titles.tokens, icon: Key, current: active === "tokens" },
    ] : [{ href: "/activate", label: common("activate"), icon: Terminal, current: false }]),
    ...(admin ? [{ href: "/account/audit", label: titles.audit, icon: ShieldCheck, current: active === "audit" }] : []),
  ];

  return <div className="grid w-full min-w-0 items-start gap-6 md:grid-cols-[minmax(15rem,15rem)_minmax(0,1fr)] lg:grid-cols-[minmax(17rem,17rem)_minmax(0,1fr)] lg:gap-10">
    <aside className="panel">
      <div className="relative isolate flex min-w-0 items-center gap-3 p-4 md:block md:px-5 md:pb-5 md:pt-14">
        <div aria-hidden className="absolute inset-x-0 top-0 -z-10 hidden h-20 border-b border-border bg-[url('/ridge.svg')] bg-cover bg-[position:78%_center] md:block" />
        <div className="w-fit shrink-0 border-4 border-card bg-card [&_svg]:size-10 md:mb-3 md:[&_svg]:size-12">
          <Avatar name={login ?? "alice"} />
        </div>
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <p className="text-lg font-semibold leading-tight">{display || login || "Alice"}</p>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">{session ? t("signedIn", { login: session.login }) : common("demoAccount")}</p>
        </div>
      </div>
      <nav aria-label={t("navigation")} className="grid grid-cols-2 gap-1 border-t border-border p-1.5 sm:grid-cols-4 md:grid-cols-1 md:p-2">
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
    <div className="w-full min-w-0 space-y-5">
      <h1 className="font-pixel text-3xl font-semibold leading-tight tracking-tight sm:text-4xl">{titles[active]}</h1>
      {children}
    </div>
  </div>;
}
