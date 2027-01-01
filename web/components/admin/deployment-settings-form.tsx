/**
 * [INPUT]: Core 与 Web 的部署快照、管理员草稿和演示标志。
 * [OUTPUT]: 四组独立的保存与回读操作、当前生效值、待重启值和只读状态。
 * [POS]: Admin 部署配置。一次只提交一组，保留其他草稿，冲突与未知结果只重读。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Database, Download, Globe, RefreshCw, Save, Server, Webhook } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { notify } from "@/components/ui/notify";
import { RequestFailure, useRetrySeconds } from "@/components/ui/request-failure";
import { Select } from "@/components/ui/select";
import type { DeploymentNetwork, DeploymentSettings } from "@/lib/admin/deployment";
import { asFailure, browserWrite, projectFailure, readFailure, type WriteFailure } from "@/lib/api/browser-write";

const endpoint = "/api/admin/settings/deployment";
const ports = ["grpcPort", "gitHttpPort", "gitSshPort", "metricsPort"] as const;
const origins = ["webOrigin", "gitHttpOrigin", "gitSshOrigin"] as const;
const groups = ["webhooks", "imports", "network", "origins"] as const;
type Group = typeof groups[number];
const scope = { webhooks: "core", imports: "web", network: "core", origins: "web" } as const;
const icons = { webhooks: Webhook, imports: Download, network: Server, origins: Globe };
const field = "h-11 w-full min-w-0 border border-border bg-background px-3 text-sm hover:border-primary disabled:cursor-not-allowed disabled:opacity-70";
const hint = "text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]";
const warning = "text-xs leading-5 text-[var(--amber)] [overflow-wrap:anywhere]";

function drafts({ core, web }: DeploymentSettings) {
  const { grpcPort, gitHttpPort, gitSshPort, metricsPort, tlsProfile } = core.network;
  return {
    webhooks: { inheritWebhooks: core.inheritWebhooks, webhookOrigins: core.webhookOrigins.join("\n") },
    imports: { restrictImports: web.restrictImports, importOrigins: web.importOrigins.join("\n") },
    network: { grpcPort: String(grpcPort || ""), gitHttpPort: String(gitHttpPort || ""),
      gitSshPort: String(gitSshPort || ""), metricsPort: String(metricsPort || ""), tlsProfile },
    origins: { webOrigin: web.webOrigin, gitHttpOrigin: web.gitHttpOrigin, gitSshOrigin: web.gitSshOrigin },
  };
}
type Drafts = ReturnType<typeof drafts>;
type Problem = { failure: WriteFailure; reload: boolean; message?: "conflict" | "unverified" | "reloadFailure" };

function list(text: string) {
  return text.split("\n").map(line => line.trim()).filter(Boolean);
}

function patch(section: Group, revision: string, draft: Drafts) {
  const common = { section, revision };
  switch (section) {
    case "webhooks": return { ...common, inheritWebhooks: draft.webhooks.inheritWebhooks,
      webhookOrigins: draft.webhooks.inheritWebhooks ? [] : list(draft.webhooks.webhookOrigins) };
    case "imports": return { ...common, restrictImports: draft.imports.restrictImports, importOrigins: list(draft.imports.importOrigins) };
    case "network": {
      const { grpcPort, gitHttpPort, gitSshPort, metricsPort, tlsProfile } = draft.network;
      const network: DeploymentNetwork = {
        grpcPort: Number(grpcPort), gitHttpPort: Number(gitHttpPort),
        gitSshPort: Number(gitSshPort), metricsPort: Number(metricsPort), tlsProfile,
      };
      return { ...common, network };
    }
    case "origins": return { ...common, ...draft.origins };
  }
}

async function readSettings(): Promise<DeploymentSettings> {
  const response = await fetch(endpoint, { cache: "no-store", redirect: "error" });
  if (!response.ok) throw await readFailure(response);
  return (await response.json()).data;
}

function same(a: Drafts[Group], b: Drafts[Group]) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function DeploymentSettingsForm({ initial, demo }: { initial: DeploymentSettings; demo: boolean }) {
  const t = useTranslations("admin.settingsSections");
  const settings = useTranslations("admin.settings");
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(() => drafts(initial));
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState<Group>();
  const [issues, setIssues] = useState<Partial<Record<Group, Problem>>>({});
  const { core, web } = saved;
  const { active, applied, tlsProfiles, tlsEnabled } = core.runtime;
  const baseline = drafts(saved);
  const dirty = (group: Group) => group === "webhooks" && draft.webhooks.inheritWebhooks
    ? !core.inheritWebhooks : !same(draft[group], baseline[group]);
  const unsaved = groups.some(dirty);
  const disabled = demo || !ready || !!pending;
  useEffect(() => { setReady(true); }, []);
  useEffect(() => {
    if (demo || !unsaved) return;
    function warn(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = true; }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [demo, unsaved]);

  function edit<K extends Group>(group: K, value: Partial<Drafts[K]>) {
    setDraft({ ...draft, [group]: { ...draft[group], ...value } });
    if (!issues[group]?.failure.retryAt) setIssues({ ...issues, [group]: undefined });
  }

  // 同一个服务的两组设置共享版本。其他草稿的底稿若也发生变化，必须单独核对。
  function accept(group: Group, latest: DeploymentSettings) {
    const fresh = drafts(latest);
    const nextIssues = { ...issues, [group]: undefined };
    let nextDraft = fresh;
    for (const other of groups) {
      if (other === group || !dirty(other)) continue;
      nextDraft = { ...nextDraft, [other]: draft[other] };
      if (!same(fresh[other], baseline[other]) && !same(fresh[other], draft[other])) {
        nextIssues[other] = { failure: projectFailure(409), reload: true, message: "conflict" };
      }
    }
    setSaved(latest);
    setDraft(nextDraft);
    setIssues(nextIssues);
  }

  async function submit(group: Group, reload: boolean) {
    if (disabled || (issues[group]?.failure.retryAt ?? 0) > Date.now()
      || (!reload && (!dirty(group) || issues[group]?.reload))) return;
    setPending(group);
    let updated: DeploymentSettings | undefined;
    try {
      const revision = saved[scope[group]].revision;
      if (!reload) updated = await browserWrite<DeploymentSettings>(endpoint, "PATCH", patch(group, revision, draft));
      const latest = await readSettings();
      if (!reload && (!updated || updated[scope[group]].revision === revision
        || latest[scope[group]].revision !== updated[scope[group]].revision
        || !same(drafts(latest)[group], drafts(updated)[group]))) {
        setIssues({ ...issues, [group]: { failure: projectFailure(409), message: "conflict", reload: true } });
        return;
      }
      accept(group, latest);
      if (!reload) notify.success(t("saved", { group: t(group) }));
    } catch (error) {
      const failure = asFailure(error, !updated && !reload);
      const problem: Problem = {
        failure,
        reload: reload || !!updated || failure.uncertain || failure.kind === "conflict" || failure.kind === "forbidden",
        message: reload ? "reloadFailure" : updated ? "unverified" : failure.kind === "conflict" ? "conflict" : undefined,
      };
      setIssues({ ...issues, [group]: problem });
    } finally { setPending(undefined); }
  }

  function panel(group: Group, children: ReactNode) {
    const Icon = icons[group];
    const id = "deployment-" + group;
    const immediate = group === "webhooks" || group === "imports";
    const problem = issues[group];
    const locked = disabled || !!problem?.reload;
    function save(event: FormEvent<HTMLFormElement>) {
      event.preventDefault();
      void submit(group, false);
    }
    return <form id={id} aria-labelledby={id + "-title"} className="panel flex min-w-0 flex-col" onSubmit={save} autoComplete="off">
      <header className="panel-heading">
        <h2 id={id + "-title"} className="section-label"><Icon aria-hidden />{t(group)}</h2>
        <span className={immediate ? "text-xs text-primary" : warning}>
          {t(immediate ? "immediate" : group === "network" ? "restartCore" : "restartWeb")}
        </span>
      </header>
      <fieldset disabled={locked} className="grid min-w-0 grow content-start gap-4 p-4 sm:p-5">
        {children}
      </fieldset>
      {problem && <RequestFailure failure={problem.failure} message={problem.message ? settings(problem.message) :
        problem.failure.kind === "invalid" ? t(`${group}Invalid`) : undefined} />}
      <Actions disabled={disabled} problem={problem} busy={pending === group} revision={saved[scope[group]].revision}
        dirty={dirty(group)} reload={() => void submit(group, true)} />
    </form>;
  }

  function values(current: string, stored: string, changed: boolean) {
    return <span className={hint}>
      <span className="block">{t("current", { value: current })}</span>
      {changed && <span className={warning}>{t("pending", { value: stored || t("inherit") })}</span>}
    </span>;
  }

  const selected = draft.network.tlsProfile;
  const unavailable = selected && !tlsProfiles.includes(selected);
  return <div id="deployment-settings" className="grid min-w-0 gap-5 text-sm lg:grid-cols-2">
    {demo && <p className={warning + " lg:col-span-2"}>{t("preview")}</p>}
    {panel("webhooks", <>
      <p className={hint + " lg:min-h-15"}>{t("webhooksHelp")}</p>
      <label className="flex min-h-11 items-center gap-2">
        <input name="inheritWebhooks" type="checkbox" className="size-4 shrink-0 accent-primary"
          checked={draft.webhooks.inheritWebhooks} onChange={event => edit("webhooks", { inheritWebhooks: event.target.checked })} />
        {t("inheritWebhooks")}
      </label>
      <OriginList name="webhookOrigins" value={draft.webhooks.inheritWebhooks ? baseline.webhooks.webhookOrigins : draft.webhooks.webhookOrigins}
        disabled={draft.webhooks.inheritWebhooks} onChange={webhookOrigins => edit("webhooks", { webhookOrigins })} />
      {draft.webhooks.inheritWebhooks && !core.inheritWebhooks && <p className={warning}>{t("restoreWebhooks")}</p>}
    </>)}
    {panel("imports", <>
      <p className={hint + " lg:min-h-15"}>{t("importsHelp")}</p>
      <label className="flex min-h-11 items-center gap-2">
        <input name="restrictImports" type="checkbox" className="size-4 shrink-0 accent-primary"
          checked={draft.imports.restrictImports} onChange={event => edit("imports", { restrictImports: event.target.checked })} />
        {t("restrictImports")}
      </label>
      <OriginList name="importOrigins" value={draft.imports.importOrigins} disabled={!draft.imports.restrictImports}
        onChange={importOrigins => edit("imports", { importOrigins })} />
      {draft.imports.restrictImports && !list(draft.imports.importOrigins).length &&
        <p className={warning} role="status">{t("blockAll")}</p>}
    </>)}
    {panel("network", <>
      <p className={hint}>{t("networkHelp")}</p>
      {core.runtime.overridesDisabled && <p className={warning}>{t("rescueCore")}</p>}
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        {ports.map(key => <div className="grid min-w-0 content-start gap-2" key={key}>
          <label htmlFor={key}>{t(key)}</label>
          <input id={key} name={key} type="number" min={0} max={65535} step={1} inputMode="numeric" className={field}
            disabled={!active[key] && !core.network[key]} value={draft.network[key]}
            placeholder={active[key] ? t("inherit") : t("disabled")} aria-describedby={key + "-status"}
            onChange={event => edit("network", { [key]: event.target.value })} />
          <div id={key + "-status"}>{values(String(active[key] || t("disabled")), baseline.network[key], core.network[key] !== applied[key])}</div>
        </div>)}
      </div>
      <div className="grid min-w-0 gap-2">
        <Select name="tlsProfile" label={t("tlsProfile")} value={selected} describedBy="tls-profile-status"
          disabled={disabled || !!issues.network?.reload || (!selected && !tlsProfiles.length)}
          options={[{ value: "", label: t("inherit") }, ...tlsProfiles.map(value => ({ value, label: value })),
            ...(unavailable ? [{ value: selected, label: t("missingProfile", { profile: selected }) }] : [])]}
          onChange={tlsProfile => edit("network", { tlsProfile })} />
        <div id="tls-profile-status">{values(tlsEnabled ? active.tlsProfile || t("defaultTls") : t("disabled"),
          core.network.tlsProfile, core.network.tlsProfile !== applied.tlsProfile)}
          {!tlsProfiles.length && <p className={hint}>{t("noProfiles")}</p>}
        </div>
      </div>
    </>)}
    {panel("origins", <>
      <p className={hint}>{t("originsHelp")}</p>
      {web.overridesDisabled && <p className={warning}>{t("rescueWeb")}</p>}
      {origins.map(key => <div className="grid min-w-0 gap-2" key={key}>
        <label htmlFor={key}>{t(key)}</label>
        <input id={key} name={key} type="url" className={field} value={draft.origins[key]} placeholder={t("inherit")}
          aria-describedby={key + "-status"} autoCapitalize="none" spellCheck={false}
          onChange={event => edit("origins", { [key]: event.target.value })} />
        <div id={key + "-status"}>{values(web.active[key] || t("notConfigured"), web[key], web[key] !== web.applied[key])}</div>
      </div>)}
    </>)}
    <ReadOnlyStatus core={core} web={web} />
  </div>;
}

function Actions({ dirty, disabled, problem, busy, revision, reload }: {
  dirty: boolean; disabled: boolean; problem?: Problem; busy: boolean; revision: string; reload: () => void;
}) {
  const t = useTranslations("admin.settings");
  const { waiting } = useRetrySeconds(problem?.failure.retryAt);
  return <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 border-t border-border p-4 sm:px-5">
    <p role="status" className={dirty ? warning : hint}>{dirty ? t("unsaved") : t("revision", { revision })}</p>
    {problem?.reload ? <Button variant="outline" className="h-11" onClick={reload} disabled={disabled || waiting}>
      <RefreshCw aria-hidden />{t("reload")}
    </Button> : <Button type="submit" className="h-11" disabled={disabled || !dirty || waiting}>
      <Save aria-hidden />{t(busy ? "saving" : "save")}
    </Button>}
  </div>;
}

function OriginList({ name, value, disabled, onChange }: {
  name: "webhookOrigins" | "importOrigins"; value: string; disabled: boolean; onChange: (value: string) => void;
}) {
  const t = useTranslations("admin.settingsSections");
  return <div className="grid min-w-0 gap-2">
    <label htmlFor={name}>{t(name)}</label>
    <textarea id={name} name={name} rows={3} className="min-h-24 w-full min-w-0 resize-y border border-border bg-background px-3 py-2 text-sm hover:border-primary disabled:opacity-70"
      value={value} disabled={disabled} spellCheck={false} autoCapitalize="none" aria-describedby={name + "-help"}
      placeholder={disabled ? t(name === "webhookOrigins" ? "noExceptions" : "noRestriction")
        : name === "webhookOrigins" ? "https://ci.example.org" : "https://gitlab.example.org"}
      onChange={event => onChange(event.target.value)} />
    <p id={name + "-help"} className={hint}>{t("onePerLine")}</p>
  </div>;
}

function ReadOnlyStatus({ core, web }: DeploymentSettings) {
  const t = useTranslations("admin.settingsSections");
  const configured = (state: boolean) => t(state ? "configured" : "notConfigured");
  const states = [
    ["database", core.database === "postgres" ? "PostgreSQL" : "SQLite"],
    ["storage", t(core.storageReady ? "ready" : "unavailable")],
    ["backup", configured(core.backupConfigured)],
    ["sessionKey", configured(web.sessionKeyConfigured)],
    ["bootstrap", configured(core.bootstrapConfigured)],
    ["webhookCa", configured(core.webhookCaConfigured)],
    ["importService", t(web.importsEnabled ? "enabled" : "disabled")],
  ] as const;
  return <section className="panel min-w-0 lg:col-span-2" aria-labelledby="deployment-status">
    <header className="panel-heading">
      <h2 className="section-label" id="deployment-status"><Database aria-hidden />{t("status")}</h2>
      <span className={hint}>{t("readOnly")}</span>
    </header>
    <dl className="grid min-w-0 gap-x-8 px-4 py-2 sm:grid-cols-2 sm:px-5">
      {states.map(([key, value]) => <div key={key} className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border py-3">
        <dt className="text-muted-foreground">{t(key)}</dt><dd>{value}</dd>
      </div>)}
    </dl>
    <p className={hint + " px-4 pb-4 pt-2 sm:px-5"}>{t("statusHelp")}</p>
  </section>;
}
