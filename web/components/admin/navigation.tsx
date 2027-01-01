/**
 * [INPUT]: 当前 Admin 页面、手册入口开关和界面语言。
 * [OUTPUT]: 健康状态、系统配置、系统邮箱和使用与运维指南的整页导航，每次跳转重新核验管理员权限。
 * [POS]: Admin 页面共用导航，避免把实例审计入口放进个人账户菜单。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { useTranslations } from "next-intl";
import { Activity, BookOpen, Building2, FolderKanban, Mail, SlidersHorizontal, UsersRound, Wrench } from "lucide-react";

export function AdminNavigation({ active, handbook = false }: { active: "health" | "audit" | "settings" | "mail" | "organizations" | "projects" | "users" | "operations"; handbook?: boolean }) {
  const t = useTranslations("admin");
  const links = [
    { key: "health" as const, href: "/admin/health", label: t("health"), Icon: Activity },
    { key: "settings" as const, href: "/admin/settings", label: t("settingsTitle"), Icon: SlidersHorizontal },
    { key: "mail" as const, href: "/admin/mail", label: t("mailTitle"), Icon: Mail },
    { key: "organizations" as const, href: "/admin/organizations", label: t("organizationsTitle"), Icon: Building2 },
    { key: "projects" as const, href: "/admin/projects", label: t("projectsTitle"), Icon: FolderKanban },
    { key: "users" as const, href: "/admin/users", label: "Users", Icon: UsersRound },
    { key: "operations" as const, href: "/admin/operations", label: "Operations", Icon: Wrench },
    ...(handbook ? [{ key: "handbook" as const, href: "/docs/index.html", label: t("handbook"), Icon: BookOpen }] : []),
  ];
  return <nav aria-label={t("admin_navigation")} className="panel mb-5 flex flex-wrap gap-1 p-1">
    {links.map(({ key, href, label, Icon }) => <a key={key} href={href} aria-current={active === key ? "page" : undefined}
      className="inline-flex min-h-11 items-center gap-2 px-3 py-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground aria-[current]:bg-muted aria-[current]:text-primary">
      <Icon size={15} aria-hidden />{label}
    </a>)}
  </nav>;
}
