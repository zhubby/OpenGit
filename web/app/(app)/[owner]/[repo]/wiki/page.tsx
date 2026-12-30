/**
 * [INPUT]: 仓库路径和 Wiki RPC 数据。
 * [OUTPUT]: Wiki 页面列表和编辑入口。
 * [POS]: 仓库知识协作入口。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { notFound, redirect } from "next/navigation";
import { currentSession } from "@/lib/auth/session";
import { webDataMode } from "@/lib/opengit/data-source";
import { openGitClient } from "@/lib/opengit/grpc";
import { WikiPage } from "@/components/knowledge/wiki-page";
export const dynamic = "force-dynamic";
export default async function RepoWikiPage({ params }: { params: Promise<{ owner: string; repo: string }> }) { const { owner, repo } = await params; const session = await currentSession(); if (webDataMode() === "remote" && !session) redirect("/login"); const pages = session && webDataMode() === "remote" ? await openGitClient().listWikiPages(session.token, { repo: `${owner}/${repo}`, query: "", after: "0", limit: "100", snapshot: "0", includeDeleted: false, includeBody: true }).then(result => Array.isArray(result.pages) ? result.pages.map(value => { const row = value as Record<string, unknown>; return { path: String(row.path ?? ""), title: String(row.title ?? ""), body: String(row.body ?? ""), version: String(row.version ?? "0"), updated: String(row.updated ?? "0") }; }) : []).catch(() => null) : []; if (pages === null) notFound(); return <WikiPage owner={owner} name={repo} initialPages={pages} />; }
