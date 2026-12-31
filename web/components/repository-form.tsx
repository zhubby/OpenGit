/**
 * [INPUT]: 当前账号、可选真实仓库与用户输入。
 * [OUTPUT]: 双语建仓和常规设置表单，独立确认归档与取消归档，冲突对照服务端版本，建仓复用同一请求的幂等键。
 * [POS]: 仓库日常操作入口，权限最终由真实服务执行。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import Link from "next/link";
import { pathPart, repositoryHref } from "@/lib/resource-routes";
import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { GitBranch, SlidersHorizontal } from "lucide-react";
import type { Repo } from "@/lib/fixtures";
import { RequestFailure } from "./ui/request-failure";
import { createAttempt, type Attempt } from "@/lib/api/recovery";
import { asFailure, browserWrite, readFailure, type WriteFailure } from "@/lib/api/browser-write";
import { Button } from "./ui/button";
import { notify } from "./ui/notify";
import { Select } from "./ui/select";
import { Avatar } from "./pixels";
import { OrganizationIcon } from "./organization-icon";

type Settings = { id: string; owner: string; name: string; description: string; branch: string; public: boolean; archived: boolean; version: string };
type OwnerOption = { name: string; kind: "user" | "organization"; description?: string; avatarSeed?: string };

export function RepositoryForm({ login, repository, owners }: { login: string; repository?: Repo; owners?: OwnerOption[] }) {
  const t = useTranslations("repository");
  const router = useRouter();
  const [owner, setOwner] = useState(repository?.owner ?? login);
  const [name, setName] = useState(repository?.name ?? "");
  const [description, setDescription] = useState(repository?.description ?? "");
  const [branch, setBranch] = useState(repository?.branch ?? "main");
  const [saved, setSaved] = useState({
    branch: repository?.branch ?? "main",
    description: repository?.description ?? "",
    public: repository?.visibility === "PUBLIC",
    archived: repository?.archived ?? false,
  });
  const [publicRepository, setPublicRepository] = useState(repository?.visibility === "PUBLIC");
  const [readme, setReadme] = useState(true);
  const [version, setVersion] = useState(repository?.version ?? "0");
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [error, setError] = useState<WriteFailure>();
  const [current, setCurrent] = useState<Settings>();
  const [checkFailed, setCheckFailed] = useState<WriteFailure>();
  const createKey = useRef<Attempt | undefined>(undefined);
  const path = `/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  const blocked = Boolean(current || checkFailed || (repository && (error?.kind === "conflict" || error?.uncertain)));

  async function readCurrent() {
    setCheckFailed(undefined);
    try {
      if (!pathPart(owner) || !pathPart(name)) return;
      const response = await fetch(path, { cache: "no-store" });
      if (!response.ok) throw await readFailure(response);
      const latest: Settings = (await response.json()).data.repository;
      if (!latest?.version || latest.owner !== pathPart(owner) || latest.name !== pathPart(name)
        || (repository?.id && repository.id !== latest.id)) throw new Error();
      setCurrent(latest);
    } catch (cause) {
      const failure = asFailure(cause);
      // 建仓请求若尚无可见仓库，只允许用户以原内容、原键再次提交。
      if (repository || failure.status !== 404) setCheckFailed(failure);
    }
  }
  function acceptVersion(latest: Settings, keepDraft: boolean) {
    setVersion(latest.version);
    // 保留用户改过的字段，未动过的字段随服务端前进，避免顺带覆盖并发更新。
    if (!keepDraft || saved.branch === branch) setBranch(latest.branch);
    if (!keepDraft || saved.public === publicRepository) setPublicRepository(latest.public);
    if (!keepDraft || saved.description === description) setDescription(latest.description);
    setSaved(latest);
    setCurrent(undefined);
    setCheckFailed(undefined);
    setError(undefined);
  }
  async function submit(event?: FormEvent, archived?: boolean) {
    event?.preventDefault();
    if (busy.current || blocked) return;
    if (archived !== undefined) {
      if (!repository || repository.role !== "5" || !window.confirm(t(archived ? "archive_confirm" : "unarchive_confirm", { name: owner + "/" + name }))) return;
    } else if (saved.archived) return;
    busy.current = true; setPending(true); setError(undefined);
    let navigating = false;
    try {
      const input = archived !== undefined ? { version, archived } : repository ? { version, description, ...(Number(repository.role) >= 5 ? { public: publicRepository, ...(branch !== saved.branch ? { branch } : {}) } : {}) } : { owner, name, description, branch, public: publicRepository, readme };
      if (!repository) createKey.current = createAttempt(input, createKey.current);
      const result = await browserWrite<{ repository: Settings }>(repository ? path : "/api/repos", repository ? "PATCH" : "POST", input, repository ? undefined : createKey.current?.key);
      if (repository) {
        acceptVersion(result.repository, archived !== undefined);
        notify.success(t("saved"));
      } else {
        router.push(repositoryHref(result.repository.owner, result.repository.name));
        navigating = true;
        return;
      }
      router.refresh();
    } catch (cause) {
      const failure = asFailure(cause, true);
      setError(failure);
      if (failure.uncertain || (repository && failure.kind === "conflict")) await readCurrent();
    } finally {
      if (!navigating) { busy.current = false; setPending(false); }
    }
  }
  async function refreshVersion() {
    if (busy.current) return;
    busy.current = true; setPending(true);
    try { await readCurrent(); } finally { busy.current = false; setPending(false); }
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
    {saved.archived && <p role="status" className="p-5 text-sm">{t("archive_read_only")}</p>}
    <fieldset disabled={pending || saved.archived || Boolean(!repository && (checkFailed || current))} className="grid min-w-0 gap-6 p-5 sm:p-6">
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
    </fieldset>
    {error && <RequestFailure failure={error} />}
    {checkFailed && <RequestFailure failure={checkFailed} />}
    {current && <section className="grid min-w-0 gap-3 border-t border-border p-5 text-sm [overflow-wrap:anywhere]" aria-live="polite">
      <h3 className="font-semibold">{t("server_version", { version: current.version })}</h3>
      <dl className="grid gap-2">
        <div><dt className="text-muted-foreground">{t("description")}</dt><dd className="whitespace-pre-wrap">{current.description || "—"}</dd></div>
        <div><dt className="text-muted-foreground">{t("default_branch")}</dt><dd>{current.branch}</dd></div>
        <div><dt className="text-muted-foreground">{t("public_repository")}</dt><dd>{t(current.public ? "visible_yes" : "visible_no")}</dd></div>
        <div><dt className="text-muted-foreground">{t("archive_status")}</dt><dd>{t(current.archived ? "visible_yes" : "visible_no")}</dd></div>
      </dl>
      {repository ? <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={pending} onClick={() => acceptVersion(current, true)}>{t("keep_draft")}</Button>
        <Button size="sm" variant="outline" disabled={pending} onClick={() => acceptVersion(current, false)}>{t("load_server")}</Button>
      </div> : <Link className="terminal-link" href={repositoryHref(current.owner, current.name)}>{t("inspect_repository", { name: current.owner + "/" + current.name })}</Link>}
    </section>}
    <footer className="flex flex-wrap gap-3 border-t border-border bg-[#14201b] px-5 py-4 sm:px-6">
      <Button type="submit" disabled={pending || blocked || saved.archived}>{pending ? t("saving") : t(repository ? "save_settings" : "create_repository")}</Button>
      {repository?.role === "5" && <Button variant="outline" disabled={pending || blocked} onClick={() => void submit(undefined, !saved.archived)}>
        {t(saved.archived ? "unarchive_repo" : "archive_repo")}
      </Button>}
      {(repository || checkFailed) && <Button disabled={pending} variant="outline" className="h-auto min-h-10 max-w-full whitespace-normal" onClick={refreshVersion}>{t(repository ? "refresh_version" : "check_repository")}</Button>}
    </footer>
  </form>;
}
