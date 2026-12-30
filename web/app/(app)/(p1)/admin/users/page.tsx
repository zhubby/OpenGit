/**
 * [INPUT]: Admin 会话和用户目录查询。
 * [OUTPUT]: 用户和令牌控制页。
 * [POS]: Admin 控制台。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { currentSession } from "@/lib/auth/session";
import { webDataMode } from "@/lib/opengit/data-source";
import { openGitClient } from "@/lib/opengit/grpc";
import { AdminUsersView } from "@/components/admin/users";
export const dynamic = "force-dynamic";
export async function generateMetadata() { return { title: (await getTranslations("admin"))("users") }; }
export default async function AdminUsersPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  if (webDataMode() !== "remote") return <AdminUsersView initialUsers={[{ login: "alice", display: "Alice", disabled: false, admin: true }]} query={(await searchParams).q} />;
  const session = await currentSession(); if (!session || !session.admin) redirect("/login"); const q = (await searchParams).q ?? "";
  const result = await openGitClient().listUsers(session.token, { after: "0", limit: "200", query: q, deleted: false });
  const users = Array.isArray(result.users) ? result.users.map(value => { const row = value as Record<string, unknown>; return { login: String(row.login ?? ""), display: String(row.display ?? ""), disabled: row.disabled === true, admin: row.admin === true, avatarSeed: String(row.avatarSeed ?? row.avatar_seed ?? "") }; }) : [];
  return <AdminUsersView initialUsers={users} query={q} />;
}
