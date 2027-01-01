/**
 * [INPUT]: 经授权的组织或项目目录投影、当前筛选和翻页链接。
 * [OUTPUT]: 组织与项目列表、按组织查看仓库的入口、管理操作和组织聚合详情。
 * [POS]: 复用管理导航与分页，窄屏按行排列统计和项目 ID。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { Boxes, FolderKanban, Users } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import type { ReactNode } from "react";
import { OrganizationIcon } from "@/components/organization-icon";
import { directoryPageSize } from "@/lib/admin/directory";
import type { AdminOrganizationPage, AdminOrganizationSummary, AdminProjectPage } from "@/lib/admin/types";
import { webDataMode } from "@/lib/opengit/data-source";
import { DirectoryActions } from "./directory-actions";
import { AdminNavigation } from "./navigation";
import { AdminPagination, type AdminPaginationProps } from "./pagination";

type DirectoryProps = { query: string; limit: number; pagination: AdminPaginationProps };

function DirectoryHeader({ kind, query, limit, owner, children }: Pick<DirectoryProps, "query" | "limit"> & {
  kind: "organizations" | "projects";
  owner?: string;
  children?: ReactNode;
}) {
  const t = useTranslations("admin");
  const title = kind === "organizations" ? t("organizationsTitle") : t("projectsTitle");
  const placeholder = kind === "organizations" ? t("searchOrganizations") : t("searchProjects");
  return <>
    <AdminNavigation active={kind} />
    <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h1 className="font-pixel text-2xl font-semibold">{title}</h1>
      {kind === "organizations" ? <DirectoryActions kind={kind} demo={webDataMode() !== "remote"} />
        : <DirectoryActions kind={kind} demo={webDataMode() !== "remote"} defaultOwner={owner} />}
    </header>
    <form className="mb-3 flex flex-wrap items-center gap-2" method="get" role="search" aria-label={title}>
      {limit !== directoryPageSize && <input type="hidden" name="limit" value={limit} />}
      <input aria-label={placeholder} name="q" type="search" defaultValue={query} placeholder={placeholder}
        maxLength={200} className="min-h-9 min-w-0 flex-1 basis-44 border border-border bg-background px-3 text-sm" />
      {children}
      <button className="min-h-9 border border-primary px-4 text-xs text-primary hover:bg-muted" type="submit">{t("search")}</button>
    </form>
  </>;
}

const listStyle = "divide-y divide-border border-y border-border text-sm";
const rowStyle = "grid min-w-0 grid-cols-1 items-center gap-x-4 gap-y-1 px-3 py-2 hover:bg-muted/20 md:py-1";
const descriptionStyle = "truncate text-xs text-muted-foreground";

export function AdminOrganizationsView({ page, query, limit, pagination }: DirectoryProps & { page: AdminOrganizationPage }) {
  const t = useTranslations("admin");
  return <>
    <DirectoryHeader kind="organizations" query={query} limit={limit} />
    <section aria-label={t("organizationsTitle")} className={listStyle}>
      {page.organizations.map(org => <article key={org.name} aria-label={org.name}
        className={`${rowStyle} md:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)_auto]`}>
        <div className="flex min-w-0 items-center gap-3">
          <OrganizationIcon name={org.name} seed={org.avatarSeed} />
          <div className="min-w-0">
            <Link href={`/admin/organizations/${encodeURIComponent(org.name)}`} prefetch={false}
              className="break-all font-semibold hover:text-primary">{org.name}</Link>
            <p className={descriptionStyle} title={org.description}>{org.description || t("noDescription")}</p>
          </div>
        </div>
        <dl className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-xs md:grid md:grid-cols-[1.5fr_1fr_1.2fr_1fr]">
          {[[t("owner"), org.owner || "—"], [t("members"), org.members], [t("repositories"), org.repositories],
            [t("projects"), org.projects]].map(([label, value]) =>
            <div key={label} className="flex min-w-0 flex-wrap gap-x-1">
              <dt className="text-muted-foreground">{label}</dt><dd className="break-all tabular-nums">{value}</dd>
            </div>)}
        </dl>
        <DirectoryActions kind="organizations" item={org} demo={webDataMode() !== "remote"}
          previous={page.organizations.length === 1 && !pagination.nextHref ? pagination.previousHref : null} />
      </article>)}
      {!page.organizations.length && <p className="p-3 text-muted-foreground">{t("noOrganizations")}</p>}
    </section>
    <AdminPagination {...pagination} />
  </>;
}

export function AdminProjectsView({ page, query, owner, includeClosed, limit, pagination }: DirectoryProps & {
  page: AdminProjectPage;
  owner: string;
  includeClosed: boolean;
}) {
  const t = useTranslations("admin");
  return <>
    <DirectoryHeader kind="projects" owner={owner} query={query} limit={limit}>
      <input name="owner" aria-label={t("owner")} defaultValue={owner} placeholder={t("owner")} maxLength={80}
        className="min-h-9 w-40 min-w-0 grow border border-border bg-background px-3 text-sm sm:grow-0" />
      <label className="inline-flex min-h-9 items-center gap-2 px-1 text-xs">
        <input type="checkbox" name="closed" value="1" defaultChecked={includeClosed} />{t("includeClosed")}
      </label>
    </DirectoryHeader>
    <section aria-label={t("projectsTitle")} className={listStyle}>
      {page.projects.map(project => <article key={project.id} aria-label={project.owner + "/" + project.name}
        className={`${rowStyle} max-md:grid-cols-[minmax(0,1fr)_auto] md:grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)_auto_auto]`}>
        <div className="min-w-0">
          <h2 className="break-all font-semibold"><span className="font-normal text-muted-foreground">{project.owner}/</span>{project.name}</h2>
          <p className={descriptionStyle} title={project.description}>{project.description || t("noDescription")}</p>
        </div>
        <p className="col-span-2 row-start-2 break-all text-xs text-muted-foreground md:col-span-1 md:row-auto md:truncate" title={project.id}>
          {t("projectId")} {project.id}
        </p>
        <span className={`justify-self-end border px-2 py-0.5 text-xs ${project.closed ? "border-border text-muted-foreground" : "border-primary text-primary"}`}>
          {project.closed ? t("closed") : t("open")}
        </span>
        <DirectoryActions kind="projects" item={project} demo={webDataMode() !== "remote"} includeClosed={includeClosed}
          previous={page.projects.length === 1 && !pagination.nextHref ? pagination.previousHref : null} />
      </article>)}
      {!page.projects.length && <p className="p-3 text-muted-foreground">{t("noProjects")}</p>}
    </section>
    <AdminPagination {...pagination} />
  </>;
}

export function AdminOrganizationView({ organization }: { organization: AdminOrganizationSummary }) {
  const t = useTranslations("admin");
  const stats = [
    { label: t("owner"), value: organization.owner, Icon: Users },
    { label: t("members"), value: organization.members, Icon: Users },
    { label: t("repositories"), value: organization.repositories, Icon: Boxes },
    { label: t("projects"), value: organization.projects, Icon: FolderKanban },
  ];
  return <>
    <AdminNavigation active="organizations" />
    <header className="mb-5">
      <p className="mb-2 text-xs tracking-widest text-primary">{t("organizationDetail")}</p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="break-all font-pixel text-3xl font-semibold">{organization.name}</h1>
        <DirectoryActions kind="organizations" item={organization} detail demo={webDataMode() !== "remote"} />
      </div>
      <p className="mt-2 whitespace-pre-wrap break-words text-sm text-muted-foreground">{organization.description || t("noDescription")}</p>
    </header>
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      {stats.map(({ label, value, Icon }) => <div className="panel min-w-0 p-3" key={label}>
        <Icon size={18} className="text-primary" aria-hidden />
        <p className="mt-2 text-xs text-muted-foreground">{label}</p>
        <p className="mt-1 break-all text-xl font-semibold">{value}</p>
      </div>)}
    </div>
    <div className="mt-4 flex flex-wrap justify-between gap-2">
      <Link className="terminal-link inline-flex min-h-11 items-center" href="/admin/organizations">← {t("backToOrganizations")}</Link>
      <Link className="terminal-link inline-flex min-h-11 items-center" prefetch={false}
        href={`/admin/repositories?owner=${encodeURIComponent(organization.name)}`}>{t("repositoryManagement.manageOwned")} →</Link>
      <Link className="terminal-link inline-flex min-h-11 items-center" prefetch={false}
        href={`/admin/projects?owner=${encodeURIComponent(organization.name)}&closed=1`}>{t("directoryActions.manageProjects")} →</Link>
    </div>
  </>;
}
