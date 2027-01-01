/**
 * [INPUT]: 脱敏的 S3 设置和远端附件数、管理员草稿与只读预览标志。
 * [OUTPUT]: 测试连接、按版本切换新附件的存储位置和保存后核对。保留旧附件的访问目标。
 * [POS]: 系统配置的对象存储分区。凭据只从密码框提交，不写入页面状态和存储。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useRef, useState } from "react";
import { Cloud, RefreshCw, Save, Unplug } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { notify } from "@/components/ui/notify";
import { RequestFailure, useRetrySeconds } from "@/components/ui/request-failure";
import {
  objectStoragePatch, projectObjectStorage, sameStorageTarget, type ObjectStorageSettings,
} from "@/lib/admin/object-storage";
import { asFailure, browserWrite, projectFailure, readFailure, type WriteFailure } from "@/lib/api/browser-write";

const endpoint = "/api/admin/settings/object-storage";
const field = "h-11 min-w-0 w-full border border-border bg-background px-3 text-sm hover:border-primary disabled:opacity-70";
const help = "text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]";
const targets = [
  ["endpoint", "https://s3.us-east-1.amazonaws.com", 512], ["region", "us-east-1", 64],
  ["bucket", "opengit-attachments", 63], ["prefix", "opengit", 512],
] as const;

async function readSettings() {
  const response = await fetch(endpoint, { cache: "no-store", redirect: "error" });
  if (!response.ok) throw await readFailure(response);
  return projectObjectStorage((await response.json()).data);
}

type Action = "save" | "test" | "reload";
type Problem = { failure: WriteFailure; message?: string; reload?: boolean };

export function ObjectStorageForm({ initial, demo }: { initial: ObjectStorageSettings; demo: boolean }) {
  const t = useTranslations("admin.objectStorage");
  const settings = useTranslations("admin.settings");
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState<Action>();
  const [problem, setProblem] = useState<Problem>();
  const [entered, setEntered] = useState(false);
  const [tested, setTested] = useState(false);
  const access = useRef<HTMLInputElement>(null);
  const secret = useRef<HTMLInputElement>(null);
  const { waiting } = useRetrySeconds(problem?.failure.retryAt);
  const locked = saved.remoteAttachments !== "0";
  const same = sameStorageTarget(saved, draft);
  const reusable = same && saved.hasCredentials;
  const dirty = draft.enabled !== saved.enabled || (draft.enabled && (!same || entered));
  const disabled = demo || !ready || !!pending || problem?.reload;
  useEffect(() => { setReady(true); }, []);
  useEffect(() => {
    if (demo || !dirty) return;
    function warn(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = true; }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [demo, dirty]);

  function clearCredentials() {
    if (access.current) access.current.value = "";
    if (secret.current) secret.current.value = "";
    setEntered(false);
  }

  function edit(change?: Partial<ObjectStorageSettings>) {
    if (change) {
      clearCredentials();
      setDraft({ ...draft, ...change });
    } else {
      setEntered(!!access.current?.value || !!secret.current?.value);
    }
    if (!waiting) setProblem(undefined);
    setTested(false);
  }

  async function run(action: Action) {
    if (demo || !ready || pending || waiting || (action !== "reload" && problem?.reload)) return;
    if ((action === "save" && !dirty) || (action === "test" && !draft.enabled)) return;
    setPending(action);
    if (action !== "reload") setProblem(undefined);
    setTested(false);
    let updated: ObjectStorageSettings | undefined;
    try {
      if (action !== "reload") {
        const { enabled, region, bucket, prefix, pathStyle, revision } = draft;
        const input = objectStoragePatch(enabled ? {
          enabled, revision, endpoint: draft.endpoint.trim(), region: region.trim(), bucket: bucket.trim(), prefix: prefix.trim(), pathStyle,
          accessKeyId: access.current?.value, secretAccessKey: secret.current?.value,
        } : { enabled, revision });
        if (!input || (input.enabled && !input.accessKeyId && !reusable)) throw projectFailure(400);
        if (action === "test") {
          const result = await browserWrite<{ tested: boolean }>(endpoint, "POST", input);
          if (result.tested !== true) throw projectFailure(502);
          setTested(true);
          return;
        }
        updated = projectObjectStorage(await browserWrite<ObjectStorageSettings>(endpoint, "PATCH", input));
        clearCredentials();
        if (updated.revision === saved.revision || updated.enabled !== input.enabled ||
          (input.enabled && !sameStorageTarget(updated, input))) throw projectFailure(409);
      }
      const latest = await readSettings();
      if (updated && (updated.revision !== latest.revision || updated.enabled !== latest.enabled ||
        !sameStorageTarget(updated, latest) || updated.hasCredentials !== latest.hasCredentials)) throw projectFailure(409);
      clearCredentials();
      setSaved(latest);
      setDraft(latest);
      setProblem(undefined);
      if (updated) notify.success(t("saved"));
    } catch (error) {
      const failure = asFailure(error, action === "save" && !updated);
      const conflict = failure.status === 409;
      const uncertain = action === "save" && failure.uncertain;
      const reload = !!updated || action === "reload" || conflict || uncertain || failure.kind === "forbidden";
      if (reload) clearCredentials();
      const message = conflict ? settings("conflict") : action === "reload" ? settings("reloadFailure") :
        updated ? settings("unverified") : uncertain ? settings("uncertain") :
        failure.kind === "invalid" ? t("invalid") : failure.status === 412 || action === "test" ? t("testFailure") : undefined;
      setProblem({ failure, message, reload });
    } finally { setPending(undefined); }
  }

  return <form id="object-storage-settings" className="panel min-w-0 text-sm" autoComplete="off" aria-labelledby="storage-title"
    onSubmit={event => { event.preventDefault(); void run("save"); }}>
    <header className="panel-heading">
      <h2 id="storage-title" className="section-label"><Cloud aria-hidden />{t("title")}</h2>
      <span className="text-xs text-primary">{t(saved.enabled ? "s3" : "local")}</span>
    </header>
    <fieldset className="grid min-w-0 gap-4 p-4 sm:p-5" disabled={disabled}>
      <p className="max-w-3xl leading-6 text-muted-foreground">{t("scope")}</p>
      <label className="flex min-h-8 items-center gap-3 font-semibold">
        <input name="enabled" type="checkbox" className="size-4 shrink-0 accent-primary" checked={draft.enabled}
          onChange={e => edit({ enabled: e.target.checked })} />{t("enable")}
      </label>
      {locked && <p className="text-xs leading-5 text-[var(--amber)]">{t("locked", { count: saved.remoteAttachments })}</p>}
      <fieldset className="grid min-w-0 gap-4 sm:grid-cols-2" disabled={!draft.enabled || locked}>
        {targets.map(([key, placeholder, maxLength]) => <label key={key} className="grid min-w-0 gap-2">
          {t(key)}
          <input type={key === "endpoint" ? "url" : "text"} className={field} name={key} maxLength={maxLength} placeholder={placeholder}
            autoCapitalize="none" spellCheck={false} required={key !== "prefix"} value={draft[key]} onChange={e => edit({ [key]: e.target.value })} />
        </label>)}
        <label className="col-span-full flex min-h-8 items-center gap-3">
          <input name="pathStyle" type="checkbox" className="size-4 shrink-0 accent-primary" checked={draft.pathStyle}
            onChange={e => edit({ pathStyle: e.target.checked })} />{t("pathStyle")}
        </label>
      </fieldset>
      <p className={help}>{t("targetHelp")}</p>
      <fieldset className="grid min-w-0 gap-4 sm:grid-cols-2" disabled={!draft.enabled}>
        {(["accessKeyId", "secretAccessKey"] as const).map(key => <label key={key} className="grid min-w-0 gap-2">
          {t(key)}
          <input name={key} type="password" ref={key === "accessKeyId" ? access : secret} className={field} autoComplete="new-password"
            maxLength={key === "accessKeyId" ? 256 : 1024} placeholder={reusable ? t("retained") : ""}
            aria-describedby="credentials-help" required={!reusable || entered} onChange={() => edit()} />
        </label>)}
      </fieldset>
      <p id="credentials-help" className={help}>{t(reusable ? "retainHelp" : "credentialsHelp")}</p>
      <p className={help}>{t("testHelp")}</p>
      {demo && <p className="text-xs text-[var(--amber)]">{settings("preview")}</p>}
    </fieldset>
    {problem && <RequestFailure failure={problem.failure} message={problem.message} />}
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 border-t border-border p-4 sm:px-5">
      <div className="min-w-0 text-xs leading-5" role="status">
        {tested && <p className="text-primary">{t("tested")}</p>}
        <p className={dirty ? "text-[var(--amber)]" : help}>{dirty ? settings("unsaved") : settings("revision", { revision: saved.revision })}</p>
      </div>
      <div className="flex min-w-0 flex-wrap gap-3">
        {problem?.reload ? <Button type="button" variant="outline" className="h-11" disabled={!!pending || waiting} onClick={() => void run("reload")}>
          <RefreshCw aria-hidden />{settings("reload")}
        </Button> : <Button id="object-storage-test" type="button" variant="outline" className="h-11" disabled={disabled || waiting || !draft.enabled}
          onClick={e => { if (e.currentTarget.form?.reportValidity()) void run("test"); }}>
          <Unplug aria-hidden />{t(pending === "test" ? "testing" : "test")}
        </Button>}
        <Button type="submit" className="h-11" disabled={disabled || waiting || !dirty}>
          <Save aria-hidden />{settings(pending === "save" ? "saving" : "save")}
        </Button>
      </div>
    </div>
  </form>;
}
