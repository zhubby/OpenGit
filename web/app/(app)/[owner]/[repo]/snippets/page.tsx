/**
 * [INPUT]: 仓库路径和 Snippet RPC 数据。
 * [OUTPUT]: 代码片段目录和创建入口。
 * [POS]: 仓库知识协作入口。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { notFound, redirect } from "next/navigation";
import { currentSession } from "@/lib/auth/session";
import { webDataMode } from "@/lib/opengit/data-source";
import { openGitClient } from "@/lib/opengit/grpc";
import { SnippetsPage } from "@/components/knowledge/snippets-page";
export const dynamic = "force-dynamic";
export default async function RepoSnippetsPage({ params }: { params: Promise<{ owner: string; repo: string }> }) { const { owner, repo } = await params; const session = await currentSession(); if (webDataMode() === "remote" && !session) redirect("/login"); const snippets = session && webDataMode() === "remote" ? await openGitClient().listSnippets(session.token, { repo: `${owner}/${repo}`, query: "", after: "", limit: "100" }).then(result => Array.isArray(result.snippets) ? result.snippets.map(value => { const row = value as Record<string, unknown>; return { id: String(row.id ?? ""), title: String(row.title ?? ""), owner: String(row.owner ?? ""), version: String(row.version ?? "0") }; }) : []).catch(() => null) : []; if (snippets === null) notFound(); return <SnippetsPage repo={`${owner}/${repo}`} initial={snippets} />; }
