/**
 * [INPUT]: 当前 Admin 页面和界面语言。
 * [OUTPUT]: 健康状态与审计日志之间的整页导航，每次跳转重新核验管理员权限。
 * [POS]: Admin 页面共用导航，避免把实例审计入口放进个人账户菜单。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { useTranslations } from "next-intl";
import { Activity, ClipboardList } from "lucide-react";

export function AdminNavigation({ active }: { active: "health" | "audit" }) {
  const t = useTranslations("admin");
  const links = [
    { key: "health" as const, href: "/admin/health", label: t("health"), Icon: Activity },
    { key: "audit" as const, href: "/admin/audit", label: t("audit_log"), Icon: ClipboardList },
  ];
  return <nav aria-label={t("admin_navigation")} className="panel mb-5 flex flex-wrap gap-1 p-1">
    {links.map(({ key, href, label, Icon }) => <a key={key} href={href} aria-current={active === key ? "page" : undefined}
      className="inline-flex min-h-11 items-center gap-2 px-3 py-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground aria-[current]:bg-muted aria-[current]:text-primary">
      <Icon size={15} aria-hidden />{label}
    </a>)}
  </nav>;
}
