/**
 * [INPUT]: 仓库和 Forum 主题 ID。
 * [OUTPUT]: 主题详情与回复页面。
 * [POS]: Forum 主题路由。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { notFound, redirect } from "next/navigation";
import { currentSession } from "@/lib/auth/session";
import { webDataMode } from "@/lib/opengit/data-source";
import { openGitClient } from "@/lib/opengit/grpc";
import { ForumTopicPage } from "@/components/knowledge/forum-topic-page";
export const dynamic = "force-dynamic";
export default async function RepoForumTopicPage({ params }: { params: Promise<{ owner: string; repo: string; topic: string }> }) { const { owner, repo, topic } = await params; const session = await currentSession(); if (webDataMode() === "remote" && !session) redirect("/login"); if (webDataMode() !== "remote" && (owner !== "alice" || repo !== "demo" || topic !== "1")) notFound(); const data = session && webDataMode() === "remote" ? await (async () => { try { const client = openGitClient(); const [topicData, replies] = await Promise.all([client.getForumTopic(session.token, { repo: `${owner}/${repo}`, id: topic }), client.listForumReplies(session.token, { repo: `${owner}/${repo}`, topic, after: "0", limit: "100" })]); const t = topicData as Record<string, unknown>; return { topic: { id: String(t.id ?? topic), category: String(t.category ?? "general"), title: String(t.title ?? ""), body: String(t.body ?? ""), author: String(t.author ?? ""), closed: t.closed === true, version: String(t.version ?? "0") }, replies: Array.isArray(replies.replies) ? replies.replies.map(value => { const row = value as Record<string, unknown>; return { id: String(row.id ?? ""), topic: String(row.topic ?? topic), body: String(row.body ?? ""), author: String(row.author ?? ""), version: String(row.version ?? "0"), replyTo: String(row.replyTo ?? row.reply_to ?? "0") }; }) : [] }; } catch { return null; } })() : { topic: { id: topic, category: "general", title: "Discussion", body: "", author: "", closed: false, version: "1" }, replies: [] }; if (!data) notFound(); return <ForumTopicPage owner={owner} name={repo} initialTopic={data.topic} initialReplies={data.replies} />; }
