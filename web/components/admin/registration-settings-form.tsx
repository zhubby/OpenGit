/**
 * [INPUT]: 实例注册策略、管理员修改的注册方式和邮箱验证开关。
 * [OUTPUT]: 带版本保存并回读注册策略，冲突或写入结果不明时仅可重载核对。
 * [POS]: Admin 系统配置中的独立注册策略表单，演示模式只展示默认值。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { RefreshCw, Save, UserPlus } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { notify } from "@/components/ui/notify";
import { projectRegistrationPolicy, registrationModes, type RegistrationPolicy } from "@/lib/admin/registration";
import { asFailure, browserWrite, readFailure } from "@/lib/api/browser-write";

const endpoint = "/api/admin/settings/registration";
const preview: RegistrationPolicy = { mode: "open", requireEmailVerify: false, version: "1" };
type Problem = "" | "invalid" | "forbidden" | "rateLimit" | "failure" | "conflict" | "uncertain" | "unverified" | "reloadFailure";

async function readPolicy(signal?: AbortSignal) {
  const response = await fetch(endpoint, { cache: "no-store", redirect: "error", signal });
  if (!response.ok) throw await readFailure(response);
  return projectRegistrationPolicy((await response.json()).data);
}

function samePolicy(left: RegistrationPolicy, right: RegistrationPolicy) {
  return left.mode === right.mode && left.requireEmailVerify === right.requireEmailVerify;
}

export function RegistrationSettingsForm({ demo }: { demo: boolean }) {
  const t = useTranslations("admin.registrationSettings");
  const [saved, setSaved] = useState<RegistrationPolicy | null>(demo ? preview : null);
  const [draft, setDraft] = useState(saved);
  const [pending, setPending] = useState<"" | "save" | "reload">(demo ? "" : "reload");
  const [problem, setProblem] = useState<Problem>("");

  const accept = useCallback((policy: RegistrationPolicy) => {
    setSaved(policy);
    setDraft(policy);
    setProblem("");
  }, []);

  const reload = useCallback(async (signal?: AbortSignal) => {
    setPending("reload");
    try {
      const policy = await readPolicy(signal);
      if (!signal?.aborted) accept(policy);
    } catch (error) {
      if (!signal?.aborted) setProblem(asFailure(error).kind === "forbidden" ? "forbidden" : "reloadFailure");
    } finally {
      if (!signal?.aborted) setPending("");
    }
  }, [accept]);

  useEffect(() => {
    if (demo) return;
    const controller = new AbortController();
    void reload(controller.signal);
    return () => controller.abort();
  }, [demo, reload]);

  const dirty = saved && draft && !samePolicy(saved, draft);
  const needsReload = ["conflict", "uncertain", "unverified", "reloadFailure", "forbidden"].includes(problem);
  const disabled = demo || !!pending || needsReload;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || !dirty || !draft) return;
    setPending("save");
    setProblem("");
    try {
      const updated = projectRegistrationPolicy(await browserWrite<RegistrationPolicy>(endpoint, "PATCH", draft));
      try {
        const latest = await readPolicy();
        if (latest.version !== updated.version || !samePolicy(latest, draft)) {
          setProblem("conflict");
          return;
        }
        accept(latest);
        notify.success(t("saved"));
      } catch { setProblem("unverified"); }
    } catch (error) {
      const { kind, status, uncertain } = asFailure(error, true);
      setProblem(uncertain ? "uncertain" : status === 429 ? "rateLimit" : kind === "unavailable" ? "failure" : kind);
    } finally { setPending(""); }
  }

  const effectiveMode = draft?.mode === "open" && draft.requireEmailVerify ? "verified_email" : draft?.mode;
  return <form id="registration-settings" className="panel min-w-0 text-sm" onSubmit={save} autoComplete="off">
    <header className="panel-heading">
      <h2 className="section-label"><UserPlus aria-hidden />{t("title")}</h2>
    </header>
    {draft && <fieldset disabled={disabled} className="grid min-w-0 gap-4 p-4 sm:grid-cols-2 sm:p-5">
      <label className="grid min-w-0 gap-2">
        {t("mode")}
        <select name="mode" value={draft.mode} aria-describedby="registration-effect"
          className="h-11 w-full min-w-0 border border-border bg-background px-3 hover:border-primary"
          onChange={event => {
            setDraft({ ...draft, mode: event.target.value as RegistrationPolicy["mode"] });
            setProblem("");
          }}>
          {registrationModes.map(mode => <option key={mode} value={mode}>{t(mode)}</option>)}
        </select>
      </label>
      <label className="flex min-h-11 items-center gap-2 self-end">
        <input type="checkbox" name="requireEmailVerify" className="size-4 shrink-0 accent-primary"
          checked={draft.requireEmailVerify} disabled={draft.mode !== "open"} aria-describedby="registration-effect"
          onChange={event => { setDraft({ ...draft, requireEmailVerify: event.target.checked }); setProblem(""); }} />
        {t("requireEmailVerify")}
      </label>
      <p id="registration-effect" aria-live="polite" className="text-xs leading-5 text-muted-foreground sm:col-span-2">
        {effectiveMode && t(`${effectiveMode}Help`)}
      </p>
    </fieldset>}
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 border-t border-border p-4 sm:p-5">
      {problem ? <p role="alert" className="min-w-0 text-xs leading-5 text-destructive">{t(problem)}</p>
        : <p role="status" className="min-w-0 text-xs leading-5 text-muted-foreground">
          {demo ? t("preview") : pending === "reload" || !saved ? t("loading") : dirty ? t("unsaved") : t("version", { version: saved.version })}
        </p>}
      {needsReload ? <Button type="button" variant="outline" className="h-11" disabled={!!pending} onClick={() => reload()}>
        <RefreshCw aria-hidden />{t("reload")}
      </Button> : <Button type="submit" className="h-11" disabled={disabled || !dirty}>
        <Save aria-hidden />{t(pending === "save" ? "saving" : "save")}
      </Button>}
    </div>
  </form>;
}
