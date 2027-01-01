/**
 * [INPUT]: 当前 Admin 页面和界面语言。
 * [OUTPUT]: 健康状态、系统配置、组织管理、仓库管理、项目管理、用户管理和运维的双语整页导航，每次跳转重新核验管理员权限。
 * [POS]: Admin 页面共用导航，避免把实例审计入口放进个人账户菜单。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { useTranslations } from "next-intl";
import { Activity, BookMarked, Building2, FolderKanban, SlidersHorizontal, UsersRound, Wrench } from "lucide-react";

export function AdminNavigation({ active }: { active: "health" | "audit" | "settings" | "organizations" | "repositories" | "projects" | "users" | "operations" }) {
  const t = useTranslations("admin");
  const links = [
    { key: "health" as const, href: "/admin/health", label: t("health"), Icon: Activity },
    { key: "settings" as const, href: "/admin/settings", label: t("settingsTitle"), Icon: SlidersHorizontal },
    { key: "organizations" as const, href: "/admin/organizations", label: t("organizationsTitle"), Icon: Building2 },
    { key: "repositories" as const, href: "/admin/repositories", label: t("repositoriesTitle"), Icon: BookMarked },
    { key: "projects" as const, href: "/admin/projects", label: t("projectsTitle"), Icon: FolderKanban },
    { key: "users" as const, href: "/admin/users", label: t("usersTitle"), Icon: UsersRound },
    { key: "operations" as const, href: "/admin/operations", label: t("operations"), Icon: Wrench },
  ];
  return <nav aria-label={t("admin_navigation")} className="panel mb-5 flex flex-wrap gap-1 p-1">
    {links.map(({ key, href, label, Icon }) => <a key={key} href={href} aria-current={active === key ? "page" : undefined}
      className="inline-flex min-h-11 items-center gap-2 px-3 py-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground aria-[current]:bg-muted aria-[current]:text-primary">
      <Icon size={15} aria-hidden />{label}
    </a>)}
  </nav>;
}
