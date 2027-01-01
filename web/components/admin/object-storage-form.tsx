/**
 * [INPUT]: 脱敏的本地路径、S3 设置和远端资源数、管理员草稿与只读预览标志。
 * [OUTPUT]: 存储方式选择、磁盘目录或 S3 配置、读写测试、按版本保存与回读。
 * [POS]: 系统配置的资源文件存储分区。关闭弹窗即卸载草稿与密码框，凭据不写入页面状态和存储。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useRef, useState } from "react";
import { Cloud, Database, Eye, HardDrive, Pencil, RefreshCw, Save, Unplug, X } from "lucide-react";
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
  ["bucket", "opengit-resources", 63], ["prefix", "opengit", 512],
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
  const [saved, setSaved] = useState(initial);
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => { setReady(true); }, []);

  function close() {
    if (!problem?.reload && (problem?.failure.retryAt ?? 0) <= Date.now()) setProblem(undefined);
    setOpen(false);
    trigger.current?.focus();
  }

  return <>
    <p className="mb-5 max-w-3xl text-sm leading-6 text-muted-foreground">{t("scope")}</p>
    <section className="panel flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5" aria-labelledby="storage-heading">
      <div className="grid min-w-0 gap-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 id="storage-heading" className="flex items-center gap-2 text-sm font-semibold">
            <Database size={17} className="shrink-0 text-primary" aria-hidden />{t("title")}
          </h2>
          <span className={saved.enabled ? "text-xs text-primary" : "text-xs text-muted-foreground"}>{t(saved.enabled ? "s3" : "local")}</span>
        </div>
        <p className={help}>
          {saved.enabled ? <>{saved.endpoint} · {saved.region} · {saved.bucket}{saved.prefix && "/" + saved.prefix}</>
            : saved.localPath || t("defaultPath")}
        </p>
        {problem?.reload && <p role="alert" className="text-xs text-[var(--amber)]">{t("verify")}</p>}
      </div>
      <Button ref={trigger} variant="outline" aria-haspopup="dialog" disabled={!ready} onClick={() => setOpen(true)}>
        {demo ? <Eye aria-hidden /> : <Pencil aria-hidden />}{t(demo ? "view" : "edit")}
      </Button>
    </section>
    {open && <ObjectStorageDialog saved={saved} demo={demo} onRead={setSaved} onClose={close}
      problem={problem} setProblem={setProblem} />}
  </>;
}

function ObjectStorageDialog({ saved, demo, onRead, onClose, problem, setProblem }: {
  saved: ObjectStorageSettings; demo: boolean; onRead: (next: ObjectStorageSettings) => void; onClose: () => void;
  problem?: Problem; setProblem: (next?: Problem) => void;
}) {
  const t = useTranslations("admin.objectStorage");
  const settings = useTranslations("admin.settings");
  const sections = useTranslations("admin.settingsSections");
  const account = useTranslations("account");
  const dialog = useRef<HTMLDialogElement>(null);
  const selected = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(saved);
  const [pending, setPending] = useState<Action>();
  const [entered, setEntered] = useState(false);
  const [tested, setTested] = useState(false);
  const access = useRef<HTMLInputElement>(null);
  const secret = useRef<HTMLInputElement>(null);
  const { waiting } = useRetrySeconds(problem?.failure.retryAt);
  const locked = saved.remoteResources !== "0";
  const same = sameStorageTarget(saved, draft);
  const reusable = same && saved.hasCredentials;
  const dirty = !demo && (draft.enabled !== saved.enabled || (draft.enabled ? !same || entered : draft.localPath !== saved.localPath));
  const disabled = demo || !!pending || problem?.reload;
  useEffect(() => {
    dialog.current?.showModal();
    selected.current?.focus();
  }, []);
  useEffect(() => {
    if (demo || !dirty) return;
    function warn(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = true; }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [demo, dirty]);

  function close() {
    dialog.current?.close();
    onClose();
  }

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
    if (demo || pending || waiting || (action !== "reload" && problem?.reload)) return;
    if (action === "save" && !dirty) return;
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
        } : { enabled, revision, localPath: draft.localPath });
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
          (input.enabled ? !sameStorageTarget(updated, input) : updated.localPath !== input.localPath)) throw projectFailure(409);
      }
      const latest = await readSettings();
      if (updated && (updated.revision !== latest.revision || updated.enabled !== latest.enabled ||
        updated.localPath !== latest.localPath || !sameStorageTarget(updated, latest) || updated.hasCredentials !== latest.hasCredentials)) throw projectFailure(409);
      clearCredentials();
      onRead(latest);
      setProblem(undefined);
      if (updated) {
        close();
        notify.success(t("saved"));
      } else setDraft(latest);
    } catch (error) {
      const failure = asFailure(error, action === "save" && !updated);
      const conflict = failure.status === 409;
      const uncertain = action === "save" && failure.uncertain;
      const reload = !!updated || action === "reload" || conflict || uncertain || failure.kind === "forbidden";
      if (reload) clearCredentials();
      const message = conflict ? settings("conflict") : action === "reload" ? settings("reloadFailure") :
        updated ? settings("unverified") : uncertain ? settings("uncertain") :
        failure.kind === "invalid" ? t(draft.enabled ? "invalid" : "invalidPath") :
        failure.status === 412 || action === "test" ? t(draft.enabled ? "testFailure" : "pathFailure") : undefined;
      setProblem({ failure, message, reload });
    } finally { setPending(undefined); }
  }

  return <dialog ref={dialog} aria-labelledby="storage-title" onCancel={event => { event.preventDefault(); if (!pending) close(); }}
    className="panel m-auto max-h-[calc(100dvh-2rem)] w-[min(46rem,100vw-2rem)] overflow-y-auto overscroll-contain scroll-pt-16 p-0 text-foreground shadow-2xl backdrop:bg-black/70">
    <header className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-border bg-card py-2 pl-4 pr-2">
      <h2 id="storage-title" className="flex items-center gap-2 font-semibold">
        <Database size={18} className="text-primary" aria-hidden />{sections("object-storage")}
      </h2>
      <Button size="icon" variant="ghost" aria-label={account("close")} disabled={!!pending} onClick={close}><X aria-hidden /></Button>
    </header>
    <form id="object-storage-settings" method="post" className="min-w-0 text-sm" autoComplete="off"
      aria-labelledby="storage-title" aria-busy={!!pending} onSubmit={event => { event.preventDefault(); void run("save"); }}>
      <div className="grid min-w-0 gap-4 p-4 sm:p-5">
        {demo && <p className="text-xs text-[var(--amber)]">{settings("preview")}</p>}
        <fieldset className="min-w-0" disabled={!!pending || problem?.reload}>
          <legend className="mb-2 font-semibold">{t("method")}</legend>
          <div className="grid gap-2 min-[440px]:grid-cols-2">
            {([["disk", HardDrive], ["object", Cloud]] as const).map(([key, Icon]) => {
              const enabled = key === "object";
              const active = enabled === draft.enabled;
              return <label key={key} className={`flex min-h-11 cursor-pointer items-center gap-3 border px-3 focus-within:outline focus-within:outline-primary
                ${active ? "border-primary bg-primary/5 text-primary" : "border-border hover:bg-muted"}`}>
                <input ref={active ? selected : undefined} type="radio" name="storage" value={key} className="size-4 shrink-0 accent-primary"
                  checked={active} onChange={() => edit({ enabled })} />
                <Icon size={16} aria-hidden />{t(key)}
              </label>;
            })}
          </div>
        </fieldset>
        <fieldset className="grid min-w-0 gap-4" disabled={disabled}>
          {!draft.enabled ? <div className="grid min-w-0 gap-2">
            <label htmlFor="storage-path">{t("localPath")}</label>
            <input id="storage-path" name="localPath" className={field} maxLength={4096} placeholder={t("pathExample")}
              autoCapitalize="none" spellCheck={false} aria-describedby="path-help" value={draft.localPath}
              onChange={e => edit({ localPath: e.target.value })} />
            <p id="path-help" className={help}>{t("pathHelp")}</p>
          </div> : <>
            {locked && <p className="text-xs leading-5 text-[var(--amber)]">{t("locked", { count: saved.remoteResources })}</p>}
            <fieldset className="grid min-w-0 gap-4 sm:grid-cols-2" disabled={locked}>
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
            <fieldset className="grid min-w-0 gap-4 sm:grid-cols-2">
              {(["accessKeyId", "secretAccessKey"] as const).map(key => <label key={key} className="grid min-w-0 gap-2">
                {t(key)}
                <input name={key} type="password" ref={key === "accessKeyId" ? access : secret} className={field} autoComplete="new-password"
                  maxLength={key === "accessKeyId" ? 256 : 1024} placeholder={reusable ? t("retained") : ""}
                  aria-describedby="credentials-help" required={!reusable || entered} onChange={() => edit()} />
              </label>)}
            </fieldset>
            <p id="credentials-help" className={help}>{t(reusable ? "retainHelp" : "credentialsHelp")}</p>
          </>}
          <p className={help}>{t("testHelp")}</p>
        </fieldset>
      </div>
      {problem && <RequestFailure failure={problem.failure} message={problem.message} />}
      <footer className="flex min-w-0 flex-wrap items-center justify-end gap-3 border-t border-border p-4 sm:px-5">
        <div className="mr-auto min-w-0 text-xs leading-5" role="status">
          {tested && <p className="text-primary">{t(draft.enabled ? "tested" : "pathTested")}</p>}
          <p className={dirty ? "text-[var(--amber)]" : help}>{dirty ? settings("unsaved") : settings("revision", { revision: saved.revision })}</p>
        </div>
        <div className="grid w-full min-w-0 gap-2 min-[480px]:flex min-[480px]:w-auto min-[480px]:flex-wrap min-[480px]:justify-end">
          <Button variant="outline" className="h-11" disabled={!!pending} onClick={close}>{account("cancel")}</Button>
          {problem?.reload ? <Button type="button" variant="outline" className="h-11" disabled={!!pending || waiting} onClick={() => void run("reload")}>
            <RefreshCw aria-hidden />{settings("reload")}
          </Button> : <Button id="object-storage-test" type="button" variant="outline" className="h-11" disabled={disabled || waiting}
            onClick={e => { if (e.currentTarget.form?.reportValidity()) void run("test"); }}>
            <Unplug aria-hidden />{t(pending === "test" ? "testing" : draft.enabled ? "test" : "testPath")}
          </Button>}
          <Button type="submit" className="h-11" disabled={disabled || waiting || !dirty}>
            <Save aria-hidden />{settings(pending === "save" ? "saving" : "save")}
          </Button>
        </div>
      </footer>
    </form>
  </dialog>;
}
