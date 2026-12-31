/**
 * [INPUT]: 当前会话和项目列表。
 * [OUTPUT]: 跨仓项目目录与建项目表单。
 * [POS]: Project 入口。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import Link from "next/link";
import { redirect } from "next/navigation";
import { currentSession } from "@/lib/auth/session";
import { webDataMode } from "@/lib/opengit/data-source";
import { openGitClient } from "@/lib/opengit/grpc";
import { ProjectCreate } from "@/components/projects/project-create";
export const dynamic = "force-dynamic";
export default async function ProjectsPage() { const session = await currentSession(); if (webDataMode() === "remote" && !session) redirect("/login"); const projects = session && webDataMode() === "remote" ? await openGitClient().listProjects(session.token, { owner: "", after: "0", limit: "100", closed: false }).then(result => Array.isArray(result.projects) ? result.projects.map(value => { const row = value as Record<string, unknown>; return { id: String(row.id ?? ""), owner: String(row.owner ?? ""), name: String(row.name ?? ""), description: String(row.description ?? ""), closed: row.closed === true, version: String(row.version ?? "0") }; }) : []).catch(() => []) : [{ id: "00000000000040008000000000000001", owner: "studio", name: "Roadmap", description: "Project planning", closed: false, version: "1" }]; return <div className="space-y-5"><header><p className="mb-2 text-xs tracking-widest text-primary">PROJECTS</p><h1 className="font-pixel text-4xl font-semibold sm:text-5xl">Projects</h1><p className="mt-2 text-sm text-muted-foreground">Plan work across repositories.</p></header><ProjectCreate />{projects.map(project => <Link key={project.id} href={`/projects/${encodeURIComponent(project.id)}`} className="panel block p-5 hover:border-primary"><p className="text-xs text-muted-foreground">{project.owner}</p><h2 className="mt-1 text-lg font-semibold">{project.name}</h2><p className="mt-2 text-sm text-muted-foreground">{project.description}</p></Link>)}{!projects.length && <p className="panel p-5 text-sm text-muted-foreground">No projects yet.</p>}</div>; }
