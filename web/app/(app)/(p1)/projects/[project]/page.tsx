/**
 * [INPUT]: 项目标识和看板资源。
 * [OUTPUT]: 跨仓项目看板。
 * [POS]: Project 详情入口。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { notFound, redirect } from "next/navigation";
import { currentSession } from "@/lib/auth/session";
import { webDataMode } from "@/lib/opengit/data-source";
import { openGitClient } from "@/lib/opengit/grpc";
import { ProjectBoard } from "@/components/projects/project-board";
export const dynamic = "force-dynamic";
export default async function ProjectPage({ params }: { params: Promise<{ project: string }> }) { const { project } = await params; const session = await currentSession(); if (webDataMode() === "remote" && !session) redirect("/login"); if (webDataMode() !== "remote" && project !== "00000000000040008000000000000001") notFound(); const data = session && webDataMode() === "remote" ? await (async () => { const client = openGitClient(); try { const [projectResult, columns, items] = await Promise.all([client.getProject(session.token, { project }), client.listProjectColumns(session.token, { project }), client.listProjectItems(session.token, { project, column: "0", after: "0", limit: "500" })]); const row = projectResult as Record<string, unknown>; return { project: { id: String(row.id ?? project), owner: String(row.owner ?? ""), name: String(row.name ?? project), description: String(row.description ?? ""), closed: row.closed === true, version: String(row.version ?? "0") }, columns: Array.isArray(columns.columns) ? columns.columns.map(value => { const item = value as Record<string, unknown>; return { id: String(item.id ?? ""), name: String(item.name ?? ""), position: String(item.position ?? "0") }; }) : [], items: Array.isArray(items.items) ? items.items.map(value => { const item = value as Record<string, unknown>; return { id: String(item.id ?? ""), repo: String(item.repo ?? ""), number: String(item.number ?? "0"), column: String(item.column ?? "0"), note: String(item.note ?? ""), position: String(item.position ?? "0") }; }) : [] }; } catch { return null; } })() : { project: { id: project, owner: "studio", name: "Roadmap", description: "Project planning", closed: false, version: "1" }, columns: [{ id: "1", name: "Todo", position: "1" }, { id: "2", name: "Doing", position: "2" }, { id: "3", name: "Done", position: "3" }], items: [] }; if (!data) notFound(); return <ProjectBoard project={data.project} initialColumns={data.columns} initialItems={data.items} />; }
