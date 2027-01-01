/**
 * [INPUT]: 管理员会话、用户名查询、页大小和目录偏移。
 * [OUTPUT]: 含账号邮箱的用户管理页、当前操作人及保留筛选条件的翻页链接。
 * [POS]: 远端逐次鉴权，演示目录仅供只读预览。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { AdminUsersView } from "@/components/admin/users";
import { readAdminUsersPage } from "@/lib/admin/server";
import { userQuery } from "@/lib/admin/users";
import { webDataMode } from "@/lib/opengit/data-source";

export const dynamic = "force-dynamic";
export async function generateMetadata() { return { title: (await getTranslations("admin"))("usersTitle") }; }

export default async function AdminUsersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    if (typeof value !== "string") notFound();
    params.set(key, value);
  }
  const input = userQuery(params);
  if (!input) notFound();
  const { query, after, limit } = input;
  const offset = BigInt(after);
  const demo = webDataMode() !== "remote";
  const { users, viewer, nextAfter } = demo ? {
    users: offset === BigInt(0) && "alice".includes(query.toLowerCase())
      ? [{ login: "alice", display: "Alice", email: "alice@example.test", admin: true, disabled: false, avatarSeed: "" }] : [],
    viewer: "alice", nextAfter: null,
  } : await readAdminUsersPage(input);

  function href(cursor: string) {
    const search = new URLSearchParams();
    if (query) search.set("q", query);
    if (limit !== 20) search.set("limit", String(limit));
    if (cursor !== "0") search.set("after", cursor);
    return "/admin/users" + (search.size ? "?" + search : "");
  }
  const page = Number(offset / BigInt(limit)) + 1;
  return <AdminUsersView users={users} viewer={viewer} demo={demo} query={query} limit={limit} pagination={{
    firstHref: href("0"), previousHref: offset > BigInt(0) ? href(String(offset > BigInt(limit) ? offset - BigInt(limit) : 0)) : null,
    nextHref: nextAfter ? href(nextAfter) : null, page: Number.isSafeInteger(page) ? page : null,
  }} />;
}
