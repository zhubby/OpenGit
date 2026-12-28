/**
 * [INPUT]: 已授权的组织或项目目录投影、查询状态和分页游标。
 * [OUTPUT]: Admin 组织与项目只读管理界面及本地化分页入口。
 * [POS]: 仅展示脱敏摘要，不提供 P1 写入操作。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { Building2, FolderKanban, Users, Boxes } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import type { AdminOrganizationPage, AdminOrganizationSummary, AdminProjectPage } from "@/lib/admin/types";
import { AdminNavigation } from "./navigation";

function Stat({ label, value, Icon }: { label: string; value: string; Icon: typeof Users }) {
  return <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Icon size={13} aria-hidden />{label} {value}</span>;
}

export function AdminOrganizationsView({ page, query = "", basePath = "/admin/organizations" }: { page: AdminOrganizationPage; query?: string; basePath?: string }) {
  const t = useTranslations("admin");
  return <><AdminNavigation active="organizations" handbook />
    <header className="mb-5"><p className="mb-2 text-xs tracking-widest text-primary">{t("admin_control_plane")}</p><h1 className="font-pixel text-4xl font-semibold sm:text-5xl">{t("organizationsTitle")}</h1><p className="mt-2 text-sm text-muted-foreground">{t("organizationsDescription")}</p></header>
    <form className="panel mb-5 flex flex-wrap gap-2 p-3" method="get"><label className="sr-only" htmlFor="admin-org-q">{t("search")}</label><input id="admin-org-q" name="q" defaultValue={query} placeholder={t("searchOrganizations")} className="min-h-11 min-w-[220px] flex-1 border border-border bg-background px-3 text-sm" /><button className="min-h-11 border border-primary px-4 text-xs text-primary" type="submit">{t("search")}</button></form>
    <section className="grid gap-3">{page.organizations.map(org => <OrganizationCard key={org.name} org={org} />)}{!page.organizations.length && <p className="panel p-6 text-sm text-muted-foreground">{t("noOrganizations")}</p>}</section>
    <Pagination href={basePath} next={page.nextAfter} label={t("next_page")} />
  </>;
}

function OrganizationCard({ org }: { org: AdminOrganizationSummary }) {
  const t = useTranslations("admin");
  return <article className="panel min-w-0 p-5"><div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0"><Link href={`/admin/organizations/${encodeURIComponent(org.name)}`} className="break-all text-lg font-semibold hover:text-primary">{org.name}</Link><p className="mt-1 break-words text-sm text-muted-foreground">{org.description || t("noDescription")}</p></div><Building2 size={20} className="text-primary" aria-hidden /></div><div className="mt-4 flex flex-wrap gap-x-5 gap-y-2"><Stat label={t("owner")} value={org.owner || "—"} Icon={Users} /><Stat label={t("members")} value={org.members} Icon={Users} /><Stat label={t("repositories")} value={org.repositories} Icon={Boxes} /><Stat label={t("projects")} value={org.projects} Icon={FolderKanban} /></div></article>;
}

export function AdminOrganizationView({ organization }: { organization: AdminOrganizationSummary }) {
  const t = useTranslations("admin");
  const stats = [
    { label: t("owner"), value: organization.owner, Icon: Users },
    { label: t("members"), value: organization.members, Icon: Users },
    { label: t("repositories"), value: organization.repositories, Icon: Boxes },
    { label: t("projects"), value: organization.projects, Icon: FolderKanban },
  ];
  return <><AdminNavigation active="organizations" handbook /><header className="mb-6"><p className="mb-2 text-xs tracking-widest text-primary">{t("organizationDetail")}</p><h1 className="break-all font-pixel text-4xl font-semibold sm:text-5xl">{organization.name}</h1><p className="mt-2 text-sm text-muted-foreground">{organization.description || t("noDescription")}</p></header><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{stats.map(({ label, value, Icon }) => <div className="panel p-5" key={label}><Icon size={18} className="text-primary" aria-hidden /><p className="mt-3 text-xs text-muted-foreground">{label}</p><p className="mt-1 break-words text-xl font-semibold">{value}</p></div>)}</div><Link className="terminal-link mt-6 inline-flex min-h-11 items-center" href="/admin/organizations">← {t("backToOrganizations")}</Link></>;
}

export function AdminProjectsView({ page, query = "", owner = "", includeClosed = false, basePath = "/admin/projects" }: { page: AdminProjectPage; query?: string; owner?: string; includeClosed?: boolean; basePath?: string }) {
  const t = useTranslations("admin");
  return <><AdminNavigation active="projects" handbook /><header className="mb-5"><p className="mb-2 text-xs tracking-widest text-primary">{t("admin_control_plane")}</p><h1 className="font-pixel text-4xl font-semibold sm:text-5xl">{t("projectsTitle")}</h1><p className="mt-2 text-sm text-muted-foreground">{t("projectsDescription")}</p></header><form className="panel mb-5 flex flex-wrap gap-2 p-3" method="get"><input name="q" defaultValue={query} placeholder={t("searchProjects")} className="min-h-11 min-w-[180px] flex-1 border border-border bg-background px-3 text-sm" /><input name="owner" defaultValue={owner} placeholder={t("owner")} className="min-h-11 w-40 border border-border bg-background px-3 text-sm" /><label className="inline-flex min-h-11 items-center gap-2 px-2 text-xs"><input type="checkbox" name="closed" value="1" defaultChecked={includeClosed} />{t("includeClosed")}</label><button className="min-h-11 border border-primary px-4 text-xs text-primary" type="submit">{t("search")}</button></form><section className="grid gap-3">{page.projects.map(project => <article className="panel min-w-0 p-5" key={project.id}><div className="flex flex-wrap justify-between gap-2"><div><p className="text-xs text-muted-foreground">{project.owner}</p><h2 className="break-all text-lg font-semibold">{project.name}</h2></div><span className={`border px-2 py-1 text-xs ${project.closed ? "border-muted-foreground text-muted-foreground" : "border-primary text-primary"}`}>{project.closed ? t("closed") : t("open")}</span></div><p className="mt-2 break-words text-sm text-muted-foreground">{project.description || t("noDescription")}</p><p className="mt-4 text-xs text-muted-foreground">{t("projectId")} {project.id}</p></article>)}{!page.projects.length && <p className="panel p-6 text-sm text-muted-foreground">{t("noProjects")}</p>}</section><Pagination href={basePath} next={page.nextAfter} label={t("next_page")} /></>;
}

function Pagination({ href, next, label }: { href: string; next: string | null; label: string }) { return next ? <a className="terminal-link mt-5 inline-flex min-h-11 items-center" href={`${href}?after=${encodeURIComponent(next)}`}>{label} →</a> : null; }
