/**
 * [INPUT]: 已授权的用户摘要、当前登录名、搜索条件和分页链接。
 * [OUTPUT]: 双语用户管理列表，账号邮箱在窄屏移至用户名下方，所有写操作通过确认弹窗执行。
 * [POS]: 实例管理控制台。本人及演示账号只读，操作后由服务端重新读取目录。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import { UserPlus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import type { AdminUser } from "@/lib/admin/users";
import { AdminNavigation } from "./navigation";
import { AdminPagination, type AdminPaginationProps } from "./pagination";
import { UserDialog, type UserAction } from "./user-dialog";

type Props = {
  users: AdminUser[];
  query: string;
  limit: number;
  demo: boolean;
  viewer: string;
  pagination: AdminPaginationProps;
};

const columns = "min-w-0 items-center gap-x-3 gap-y-1 px-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_9rem_5rem_15rem]";
const actionStyle = "min-h-9 px-2 hover:bg-muted hover:text-primary disabled:opacity-50 md:min-h-8";

export function AdminUsersView({ users, query, limit, demo, viewer, pagination }: Props) {
  const t = useTranslations("admin");
  const u = useTranslations("admin.userManagement");
  const router = useRouter();
  const [action, setAction] = useState<UserAction | null>(null);
  const [refreshing, startTransition] = useTransition();

  function refresh() {
    const previous = pagination.previousHref;
    startTransition(() => {
      if (action?.kind === "delete" && users.length === 1 && !pagination.nextHref && previous) {
        router.replace(previous, { scroll: false });
      } else router.refresh();
    });
  }

  return <>
    <AdminNavigation active="users" />
    <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h1 className="font-pixel text-2xl font-semibold">{t("usersTitle")}</h1>
      <Button size="sm" disabled={demo || refreshing} onClick={() => setAction({ kind: "create" })}>
        <UserPlus aria-hidden />{u("create")}
      </Button>
    </header>
    <form className="mb-3 flex gap-2" method="get" role="search" aria-label={t("usersTitle")}>
      <input type="search" name="q" maxLength={200} defaultValue={query} aria-label={u("search")} placeholder={u("search")}
        className="min-h-9 min-w-0 flex-1 border border-border bg-background px-3 text-sm" />
      {limit !== 20 && <input type="hidden" name="limit" value={limit} />}
      <button type="submit" className="min-h-9 border border-primary px-4 text-xs text-primary hover:bg-muted">{t("search")}</button>
    </form>
    <section aria-label={t("usersTitle")} aria-busy={refreshing} className="divide-y divide-border border-y border-border text-xs">
      <div className={columns + " hidden bg-muted/40 py-2 text-muted-foreground lg:grid"}>
        <span>{u("login")}</span><span>{u("email")}</span><span>{u("role")}</span><span>{u("status")}</span><span className="text-right">{u("actions")}</span>
      </div>
      {users.map(user => <article key={user.login} aria-label={user.login} className={columns + " grid grid-cols-[minmax(0,1fr)_auto] py-2 hover:bg-muted/20 lg:py-1"}>
        <div className="col-span-full flex min-w-0 flex-wrap items-baseline gap-x-2 lg:col-span-1">
          <h2 className="break-all text-sm font-semibold">{user.login}</h2>
          {user.display && user.display !== user.login && <span className="truncate text-muted-foreground" title={user.display}>{user.display}</span>}
        </div>
        <span className="col-span-full min-w-0 break-all text-muted-foreground lg:col-span-1">
          <span className="sr-only">{u("email")} </span><bdi>{user.email || "—"}</bdi>
        </span>
        <span>{u(user.admin ? "admin" : "user")}</span>
        <span className={user.disabled ? "text-muted-foreground" : "text-primary"}>{u(user.disabled ? "disabled" : "active")}</span>
        <div className="col-span-full flex min-h-8 flex-wrap items-center justify-end gap-1 lg:col-span-1">
          {user.login === viewer || demo ? <span className="text-muted-foreground">{u(demo ? "preview" : "self")}</span>
            : <>
              <button className={actionStyle} disabled={refreshing} onClick={() => setAction({ kind: "role", user })}>{u("assign")}</button>
              <button className={actionStyle} disabled={refreshing} onClick={() => setAction({ kind: user.disabled ? "enable" : "disable", user })}>
                {u(user.disabled ? "enable" : "disable")}
              </button>
              <button className={actionStyle + " text-destructive hover:underline"} disabled={refreshing} onClick={() => setAction({ kind: "delete", user })}>{u("delete")}</button>
            </>}
        </div>
      </article>)}
      {!users.length && <p className="p-4 text-muted-foreground">{u("empty")}</p>}
    </section>
    <AdminPagination {...pagination} />
    {action && <UserDialog action={action} onClose={() => setAction(null)} onSaved={refresh} />}
  </>;
}
