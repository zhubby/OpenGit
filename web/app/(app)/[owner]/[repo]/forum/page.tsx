/**
 * [INPUT]: 仓库路径和 Forum RPC 数据。
 * [OUTPUT]: 讨论区主题页。
 * [POS]: 仓库知识协作入口。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { notFound, redirect } from "next/navigation";
import { currentSession } from "@/lib/auth/session";
import { webDataMode } from "@/lib/opengit/data-source";
import { openGitClient } from "@/lib/opengit/grpc";
import { ForumPage } from "@/components/knowledge/forum-page";
export const dynamic = "force-dynamic";
export default async function RepoForumPage({ params }: { params: Promise<{ owner: string; repo: string }> }) { const { owner, repo } = await params; const session = await currentSession(); if (webDataMode() === "remote" && !session) redirect("/login"); const data = session && webDataMode() === "remote" ? await (async () => { try { const client = openGitClient(); const [topics, categories] = await Promise.all([client.listForumTopics(session.token, { repo: `${owner}/${repo}`, category: "", query: "", after: "0", limit: "100" }), client.listForumCategories(session.token, { repo: `${owner}/${repo}` })]); return { topics: Array.isArray(topics.topics) ? topics.topics.map(value => { const row = value as Record<string, unknown>; return { id: String(row.id ?? ""), category: String(row.category ?? ""), title: String(row.title ?? ""), body: String(row.body ?? ""), author: String(row.author ?? ""), closed: row.closed === true, version: String(row.version ?? "0") }; }) : [], categories: Array.isArray(categories.categories) ? categories.categories.map(value => String((value as Record<string, unknown>).name ?? "")) : [] }; } catch { return null; } })() : { topics: [], categories: ["general"] }; if (!data) notFound(); return <ForumPage owner={owner} name={repo} initialTopics={data.topics} categories={data.categories} />; }
