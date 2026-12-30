/**
 * [INPUT]: 仓库和片段 ID。
 * [OUTPUT]: 片段详情、编辑和版本历史页面。
 * [POS]: Snippet 详情路由。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { notFound, redirect } from "next/navigation";
import { currentSession } from "@/lib/auth/session";
import { webDataMode } from "@/lib/opengit/data-source";
import { openGitClient } from "@/lib/opengit/grpc";
import { SnippetDetailPage } from "@/components/knowledge/snippet-detail-page";
export const dynamic = "force-dynamic";
export default async function RepoSnippetDetailPage({ params }: { params: Promise<{ owner: string; repo: string; id: string }> }) { const { owner, repo, id } = await params; const session = await currentSession(); if (webDataMode() === "remote" && !session) redirect("/login"); const data = session && webDataMode() === "remote" ? await (async () => { try { const client = openGitClient(); const [snippetData, historyData] = await Promise.all([client.getSnippet(session.token, { repo: `${owner}/${repo}`, id, version: "0" }), client.listSnippetVersions(session.token, { repo: `${owner}/${repo}`, id, after: "0", limit: "50" })]); const row = snippetData as Record<string, unknown>; const files = Array.isArray(row.files) ? row.files.map(value => { const file = value as Record<string, unknown>; return { name: String(file.name ?? ""), content: String(file.content ?? "") }; }) : []; return { snippet: { id: String(row.id ?? id), title: String(row.title ?? ""), owner: String(row.owner ?? ""), version: String(row.version ?? "0"), files }, versions: Array.isArray(historyData.snippets) ? historyData.snippets.map(value => { const version = value as Record<string, unknown>; return { id, title: String(version.title ?? ""), owner: String(version.owner ?? ""), version: String(version.version ?? "0") }; }) : [] }; } catch { return null; } })() : { snippet: { id, title: "Snippet", owner: owner, version: "1", files: [] }, versions: [] }; if (!data) notFound(); return <SnippetDetailPage owner={owner} name={repo} id={id} initialSnippet={data.snippet} initialVersions={data.versions} />; }
