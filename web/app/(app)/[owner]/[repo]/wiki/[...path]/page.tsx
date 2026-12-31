/**
 * [INPUT]: 仓库和 Wiki 相对路径。
 * [OUTPUT]: Wiki 页面详情与版本操作。
 * [POS]: Wiki 详情路由。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { notFound, redirect } from "next/navigation";
import { currentSession } from "@/lib/auth/session";
import { webDataMode } from "@/lib/opengit/data-source";
import { openGitClient } from "@/lib/opengit/grpc";
import { WikiDetailPage } from "@/components/knowledge/wiki-detail-page";
export const dynamic = "force-dynamic";
export default async function RepoWikiDetailPage({ params }: { params: Promise<{ owner: string; repo: string; path: string[] }> }) { const { owner, repo, path } = await params; const wikiPath = path.join("/"); const session = await currentSession(); if (webDataMode() === "remote" && !session) redirect("/login"); if (webDataMode() !== "remote" && (owner !== "alice" || repo !== "demo" || wikiPath !== "Home")) notFound(); const data = session && webDataMode() === "remote" ? await (async () => { try { const client = openGitClient(); const [pageData, historyData] = await Promise.all([client.getWikiPage(session.token, { repo: `${owner}/${repo}`, path: wikiPath, version: "0" }), client.listWikiHistory(session.token, { repo: `${owner}/${repo}`, path: wikiPath, before: "0", limit: "50" })]); const row = pageData as Record<string, unknown>; const history = Array.isArray(historyData.versions) ? historyData.versions : []; return { page: { path: String(row.path ?? wikiPath), title: String(row.title ?? ""), body: String(row.body ?? ""), version: String(row.version ?? "0"), updated: String(row.updated ?? "0"), deleted: row.deleted === true }, history: history.map(value => { const item = value as Record<string, unknown>; return { version: String(item.version ?? "0"), title: String(item.title ?? ""), body: String(item.body ?? ""), updated: String(item.updated ?? "0"), deleted: item.deleted === true }; }) }; } catch { return null; } })() : { page: { path: wikiPath, title: wikiPath, body: "", version: "1" }, history: [] }; if (!data) notFound(); return <WikiDetailPage owner={owner} name={repo} initialPage={data.page} initialHistory={data.history} />; }
