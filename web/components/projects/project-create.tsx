/**
 * [INPUT]: 项目名称、所有者、说明与当前语言。
 * [OUTPUT]: 双语创建表单、名称校验和失败提示，成功后进入项目看板。
 * [POS]: 项目目录创建表单，项目标识及用户内容始终保留原文。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { browserWrite } from "@/lib/api/browser-write";

const field = "min-h-11 min-w-0 border border-border bg-background px-3 text-sm";

export function ProjectCreate() {
  const t = useTranslations("directory");
  const router = useRouter();
  const [owner, setOwner] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const validName = /^(?=.{1,80}$)[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) && !name.endsWith(".") && !name.includes("..");
    if (!validName) {
      setError(t("project_name_help"));
      return;
    }
    try {
      const result = await browserWrite<{ project: { id: string } }>("/api/projects", "POST", { owner, name, description });
      router.push(`/projects/${encodeURIComponent(result.project.id)}`);
    } catch { setError(t("project_create_failed")); }
  }

  return <section className="panel p-5">
    <button type="button" aria-expanded={open} className="min-h-10 border border-primary px-3 text-xs text-primary"
      onClick={() => setOpen(value => !value)}>{open ? t("close") : t("project_new")}</button>
    {open && <form onSubmit={submit} aria-label={t("project_create")} className="mt-4 grid gap-2 sm:grid-cols-3">
      <input required value={owner} onChange={event => setOwner(event.target.value)} aria-label={t("project_owner")} placeholder={t("project_owner")} className={field} />
      <input required value={name} onChange={event => setName(event.target.value)} aria-label={t("project_name")} placeholder={t("project_name")}
        pattern="[A-Za-z0-9][A-Za-z0-9._\-]{0,79}" maxLength={80} title={t("project_name_help")} className={field} />
      <input value={description} onChange={event => setDescription(event.target.value)} aria-label={t("description")} placeholder={t("description")} className={field} />
      <button className="min-h-11 border border-primary px-3 text-xs text-primary sm:col-span-3" type="submit">{t("project_create")}</button>
      {error && <p role="alert" className="text-sm text-destructive sm:col-span-3">{error}</p>}
    </form>}
  </section>;
}
