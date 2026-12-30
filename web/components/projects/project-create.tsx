/**
 * [INPUT]: 项目名称、所有者和说明。
 * [OUTPUT]: 新项目并导航到项目板。
 * [POS]: 项目目录创建表单。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { browserWrite } from "@/lib/api/browser-write";
export function ProjectCreate() { const router = useRouter(); const [owner, setOwner] = useState(""); const [name, setName] = useState(""); const [description, setDescription] = useState(""); const [open, setOpen] = useState(false); const [error, setError] = useState(""); async function submit(event: React.FormEvent) { event.preventDefault(); try { const result = await browserWrite<{ project: { id: string } }>("/api/projects", "POST", { owner, name, description }); router.push(`/projects/${encodeURIComponent(result.project.id)}`); } catch { setError("Unable to create project."); } } return <section className="panel p-5"><button type="button" className="min-h-10 border border-primary px-3 text-xs text-primary" onClick={() => setOpen(value => !value)}>{open ? "Close" : "New project"}</button>{open && <form onSubmit={submit} className="mt-4 grid gap-2 sm:grid-cols-3"><input required value={owner} onChange={event => setOwner(event.target.value)} placeholder="Owner" className="min-h-11 border border-border bg-background px-3 text-sm" /><input required value={name} onChange={event => setName(event.target.value)} placeholder="Project name" className="min-h-11 border border-border bg-background px-3 text-sm" /><input value={description} onChange={event => setDescription(event.target.value)} placeholder="Description" className="min-h-11 border border-border bg-background px-3 text-sm" /><button className="min-h-11 border border-primary px-3 text-xs text-primary sm:col-span-3" type="submit">Create project</button>{error && <p className="text-sm text-destructive sm:col-span-3">{error}</p>}</form>}</section>; }
