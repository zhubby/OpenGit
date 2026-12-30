/**
 * [INPUT]: Admin 用户目录和状态写入回调。
 * [OUTPUT]: 可搜索、可停用/启用的用户管理表。
 * [POS]: 实例管理员控制台。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import { useState } from "react";
import { browserWrite, WriteFailure } from "@/lib/api/browser-write";
import { AdminNavigation } from "./navigation";

type User = { login: string; display: string; disabled: boolean; admin: boolean; avatarSeed?: string };
export function AdminUsersView({ initialUsers, query = "" }: { initialUsers: User[]; query?: string }) {
  const [users, setUsers] = useState(initialUsers); const [error, setError] = useState(""); const [pending, setPending] = useState<string | null>(null);
  async function toggle(user: User) {
    setPending(user.login); setError("");
    try { await browserWrite(`/api/admin/users`, "PATCH", { login: user.login, disabled: !user.disabled }); setUsers(rows => rows.map(row => row.login === user.login ? { ...row, disabled: !row.disabled } : row)); }
    catch (cause) { setError(cause instanceof WriteFailure ? `Unable to update ${user.login}.` : "Unable to update user."); }
    finally { setPending(null); }
  }
  return <><AdminNavigation active="users" handbook /><header className="mb-5"><p className="mb-2 text-xs tracking-widest text-primary">ADMIN CONTROL PLANE</p><h1 className="font-pixel text-4xl font-semibold sm:text-5xl">Users</h1><p className="mt-2 text-sm text-muted-foreground">Search accounts and change the disabled state.</p></header><form className="panel mb-5 flex gap-2 p-3" method="get"><input name="q" defaultValue={query} placeholder="Search users" className="min-h-11 min-w-0 flex-1 border border-border bg-background px-3 text-sm" /><button type="submit" className="min-h-11 border border-primary px-4 text-xs text-primary">Search</button></form>{error && <p role="alert" className="mb-4 text-sm text-destructive">{error}</p>}<section className="panel overflow-x-auto"><table className="w-full min-w-[42rem] text-left text-sm"><thead className="border-b border-border text-xs text-muted-foreground"><tr><th className="p-3">Login</th><th className="p-3">Display</th><th className="p-3">Role</th><th className="p-3">Status</th><th className="p-3 text-right">Action</th></tr></thead><tbody>{users.map(user => <tr key={user.login} className="border-b border-border last:border-0"><td className="p-3 font-semibold">{user.login}</td><td className="p-3">{user.display || "—"}</td><td className="p-3">{user.admin ? "Admin" : "User"}</td><td className="p-3">{user.disabled ? "Disabled" : "Active"}</td><td className="p-3 text-right"><button type="button" disabled={pending === user.login} onClick={() => void toggle(user)} className="min-h-9 border border-border px-3 text-xs hover:border-primary hover:text-primary">{pending === user.login ? "Saving…" : user.disabled ? "Enable" : "Disable"}</button></td></tr>)}</tbody></table>{!users.length && <p className="p-6 text-sm text-muted-foreground">No users found.</p>}</section></>;
}
