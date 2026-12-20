/**
 * [INPUT]: 当前账号、可选真实仓库与用户输入。
 * [OUTPUT]: 双语建仓或基础设置表单，失败保留输入且不自动重试。
 * [POS]: 仓库日常操作入口，权限最终由真实服务执行。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import type { Repo } from "@/lib/fixtures";
import { browserWrite, WriteFailure } from "@/lib/api/browser-write";
import { Button } from "./ui/button";

export function RepositoryForm({ login, repository }: { login: string; repository?: Repo }) {
  const t = useTranslations("repository");
  const router = useRouter();
  const [owner, setOwner] = useState(repository?.owner ?? login);
  const [name, setName] = useState(repository?.name ?? "");
  const [description, setDescription] = useState(repository?.description ?? "");
  const [branch, setBranch] = useState(repository?.branch ?? "main");
  const [savedBranch, setSavedBranch] = useState(repository?.branch ?? "main");
  const [internal, setInternal] = useState(repository?.visibility === "INTERNAL");
  const [readme, setReadme] = useState(true);
  const [version, setVersion] = useState(repository?.version ?? "0");
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault(); if (busy.current) return;
    busy.current = true; setPending(true); setError(""); setSaved(false);
    try {
      const input = repository ? { version, description, ...(Number(repository.role) >= 5 ? { internal, ...(branch !== savedBranch ? { branch } : {}) } : {}) } : { owner, name, description, branch, internal, readme };
      const result = await browserWrite<{ repository: { owner: string; name: string; version: string } }>(repository ? `/api/repos/${owner}/${name}` : "/api/repos", repository ? "PATCH" : "POST", input);
      setVersion(result.repository.version); setSavedBranch(branch); setSaved(true);
      if (!repository) router.push(`/repos/${result.repository.owner}/${result.repository.name}`);
      router.refresh();
    } catch (cause) { setError(t(`write_${cause instanceof WriteFailure ? cause.kind : "unavailable"}`)); }
    finally { busy.current = false; setPending(false); }
  }
  async function refreshVersion() {
    setPending(true);
    try {
      const response = await fetch(`/api/repos/${owner}/${name}`, { cache: "no-store" });
      if (!response.ok) throw new Error();
      setVersion((await response.json()).data.repository.version); setError("");
    } catch { setError(t("write_unavailable")); } finally { setPending(false); }
  }
  const inputStyle = "mt-2 w-full border border-border bg-background p-3 text-sm";
  return <form onSubmit={submit} className="panel grid max-w-2xl gap-5 p-5">
    {!repository && <><label>{t("owner")}<input required maxLength={80} value={owner} onChange={event => setOwner(event.target.value)} className={inputStyle} /><span className="mt-1 block text-xs text-muted-foreground">{t("owner_hint")}</span></label><label>{t("repository_name")}<input required maxLength={80} value={name} onChange={event => setName(event.target.value)} className={inputStyle} /></label></>}
    <div><label htmlFor="repository-description">{t("description")}</label><textarea id="repository-description" rows={3} maxLength={2048} value={description} onChange={event => setDescription(event.target.value)} className={inputStyle} /></div>
    <label>{t("default_branch")}<input required maxLength={240} disabled={Boolean(repository && Number(repository.role) < 5)} value={branch} onChange={event => setBranch(event.target.value)} className={inputStyle} />{repository && <span className="mt-1 block text-xs text-muted-foreground">{t("branch_exists_hint")}</span>}</label>
    <label className="flex items-center gap-3"><input type="checkbox" disabled={Boolean(repository && Number(repository.role) < 5)} checked={internal} onChange={event => setInternal(event.target.checked)} />{t("internal_repository")}</label>
    {!repository && <label className="flex items-center gap-3"><input type="checkbox" checked={readme} onChange={event => setReadme(event.target.checked)} />{t("initialize_readme")}</label>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {saved && <p role="status" className="text-sm text-primary">{t("saved")}</p>}
    <div className="flex flex-wrap gap-3"><Button type="submit" disabled={pending}>{pending ? t("saving") : t(repository ? "save_settings" : "create_repository")}</Button>{repository && <Button disabled={pending} variant="outline" onClick={refreshVersion}>{t("refresh_version")}</Button>}</div>
  </form>;
}
