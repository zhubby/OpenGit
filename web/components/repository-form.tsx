/**
 * [INPUT]: 当前账号、可选真实仓库与用户输入。
 * [OUTPUT]: 双语建仓和常规设置表单，所有者与仓库名并排等高，分支图标垂直居中。建仓成功后进入仓库短地址，保存设置后顶部通知，失败保留输入且不自动重试。
 * [POS]: 仓库日常操作入口，权限最终由真实服务执行。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { repositoryHref } from "@/lib/resource-routes";
import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { GitBranch, SlidersHorizontal } from "lucide-react";
import type { Repo } from "@/lib/fixtures";
import { browserWrite, WriteFailure } from "@/lib/api/browser-write";
import { Button } from "./ui/button";
import { notify } from "./ui/notify";
import { Select } from "./ui/select";
import { Avatar } from "./pixels";
import { OrganizationIcon } from "./organization-icon";

type OwnerOption = { name: string; kind: "user" | "organization"; description?: string; avatarSeed?: string };

export function RepositoryForm({ login, repository, owners }: { login: string; repository?: Repo; owners?: OwnerOption[] }) {
  const t = useTranslations("repository");
  const router = useRouter();
  const [owner, setOwner] = useState(repository?.owner ?? login);
  const [name, setName] = useState(repository?.name ?? "");
  const [description, setDescription] = useState(repository?.description ?? "");
  const [branch, setBranch] = useState(repository?.branch ?? "main");
  const [savedBranch, setSavedBranch] = useState(repository?.branch ?? "main");
  const [publicRepository, setPublicRepository] = useState(repository?.visibility === "PUBLIC");
  const [readme, setReadme] = useState(true);
  const [version, setVersion] = useState(repository?.version ?? "0");
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault(); if (busy.current) return;
    busy.current = true; setPending(true); setError("");
    try {
      const input = repository ? { version, description, ...(Number(repository.role) >= 5 ? { public: publicRepository, ...(branch !== savedBranch ? { branch } : {}) } : {}) } : { owner, name, description, branch, public: publicRepository, readme };
      const result = await browserWrite<{ repository: { owner: string; name: string; version: string } }>(repository ? `/api/repos/${owner}/${name}` : "/api/repos", repository ? "PATCH" : "POST", input);
      setVersion(result.repository.version); setSavedBranch(branch);
      if (repository) notify.success(t("saved"));
      else router.push(repositoryHref(result.repository.owner, result.repository.name));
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
  const inputStyle = "block w-full border border-border bg-background px-3 py-3 text-sm transition-colors focus:border-primary focus:outline-none";
  const ownerOptions = (owners?.length ? owners : [{ name: login, kind: "user" as const }]).map(item => ({
    value: item.name,
    label: item.kind === "organization" ? `${item.name} · ${t("organization_owner")}` : `${item.name} · ${t("personal_owner")}`,
    icon: <span className="grid size-6 shrink-0 place-items-center border border-border bg-card [&_svg]:size-5">
      {item.kind === "organization" ? <OrganizationIcon name={item.name} seed={item.avatarSeed} /> : <Avatar name={item.name} />}
    </span>,
  }));
  return <form onSubmit={submit} className="panel min-w-0 overflow-hidden">
    {repository ? <header className="panel-heading min-h-16">
      <h2 id="repository-config-heading" className="font-semibold">{t("repository_configuration")}</h2>
    </header> : <header className="border-b border-border bg-[#14201b] px-5 py-4 sm:px-6">
      <div className="section-label"><SlidersHorizontal aria-hidden="true" />{t("repository_details")}</div>
      <p className="mt-2 text-xs leading-5 text-muted-foreground">{t("repository_details_hint")}</p>
    </header>}
    <div className="grid min-w-0 gap-6 p-5 sm:p-6">
      {!repository && <section className="grid min-w-0 gap-4" aria-labelledby="repository-identity-heading">
        <div><h2 id="repository-identity-heading" className="text-sm font-semibold">{t("repository_identity")}</h2><p className="mt-1 text-xs text-muted-foreground">{t("repository_identity_hint")}</p></div>
        <div className="grid min-w-0 gap-x-4 text-xs text-muted-foreground sm:grid-cols-2">
          <Select name="owner" label={t("owner")} options={ownerOptions} value={owner} onChange={setOwner} describedBy="repository-owner-hint" />
          <span id="repository-owner-hint" className="mt-1 text-[11px] leading-5 sm:row-start-2">{t("owner_hint")}</span>
          <label className="mt-4 flex min-w-0 flex-col gap-2 sm:col-start-2 sm:row-start-1 sm:mt-0">
            {t("repository_name")}
            <input required maxLength={80} value={name} onChange={event => setName(event.target.value)} className={`${inputStyle} grow`} />
          </label>
        </div>
      </section>}
      <section className="grid min-w-0 gap-4" aria-labelledby="repository-config-heading">
        {!repository && <div><h2 id="repository-config-heading" className="text-sm font-semibold">{t("repository_configuration")}</h2><p className="mt-1 text-xs text-muted-foreground">{t("repository_configuration_hint")}</p></div>}
        <label className="min-w-0 text-xs text-muted-foreground" htmlFor="repository-description">{t("description")}<textarea id="repository-description" rows={3} maxLength={2048} value={description} onChange={event => setDescription(event.target.value)} className={`${inputStyle} mt-2`} /></label>
        <label className="min-w-0 text-xs text-muted-foreground">
          {t("default_branch")}
          <span className="relative mt-2 flex items-center">
            <GitBranch aria-hidden="true" className="pointer-events-none absolute left-3 size-4 text-primary" />
            <input required maxLength={240} disabled={Boolean(repository && Number(repository.role) < 5)} value={branch} onChange={event => setBranch(event.target.value)} className={`${inputStyle} pl-10`} />
          </span>
          {repository && <span className="mt-1 block text-[11px] leading-5">{t("branch_exists_hint")}</span>}
        </label>
        <div className="grid gap-3 border-t border-border pt-4 text-sm">
          <label className="flex items-start gap-3"><input className="mt-0.5" type="checkbox" disabled={Boolean(repository && Number(repository.role) < 5)} checked={publicRepository} onChange={event => setPublicRepository(event.target.checked)} /><span><span className="block text-foreground">{t("public_repository")}</span></span></label>
          {!repository && <label className="flex items-start gap-3"><input className="mt-0.5" type="checkbox" checked={readme} onChange={event => setReadme(event.target.checked)} /><span><span className="block text-foreground">{t("initialize_readme")}</span><span className="mt-1 block text-xs text-muted-foreground">{t("initialize_readme_hint")}</span></span></label>}
        </div>
      </section>
      {error && <p role="alert" className="border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
    </div>
    <footer className="flex flex-wrap gap-3 border-t border-border bg-[#14201b] px-5 py-4 sm:px-6"><Button type="submit" disabled={pending}>{pending ? t("saving") : t(repository ? "save_settings" : "create_repository")}</Button>{repository && <Button disabled={pending} variant="outline" onClick={refreshVersion}>{t("refresh_version")}</Button>}</footer>
  </form>;
}
