/**
 * [INPUT]: 当前系统配置、管理员修改的限额、维护和存储草稿和演示标志。
 * [OUTPUT]: 带版本保存全部字段并回读核对，冲突或结果不明时提供只读重载。
 * [POS]: Admin 系统配置表单，恢复默认仅影响本地草稿，写入不自动重试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useState, type FormEvent } from "react";
import { ArrowLeftRight, Gauge, HardDrive, Radio, Timer, RefreshCw, RotateCcw, Save } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { notify } from "@/components/ui/notify";
import { asFailure, browserWrite, readFailure } from "@/lib/api/browser-write";
import {
  defaultSystemSettings, parseSystemSettings, projectSystemSettings, settingKeys, systemLimits, tooFewRequests,
  type SettingKey, type SystemSettings,
} from "@/lib/admin/settings";

const endpoint = "/api/admin/settings";
const groups = [
  { title: "transfers", Icon: ArrowLeftRight, fields: ["gitTransfers", "lfsTransfers", "fileTransfers", "archiveTransfers", "totalTransfers", "transferWaitMs"] },
  { title: "events", Icon: Radio, fields: ["subscriptions", "subscriptionQueries", "webSubscriptions", "webReaders", "retrySeconds"] },
  { title: "requests", Icon: Gauge, fields: ["requestsPerMinute"] },
  { title: "maintenance", Icon: Timer, fields: ["verifyIntervalSeconds", "gcIntervalSeconds", "refRetentionDays"] },
  { title: "storage", Icon: HardDrive, fields: ["minFreeBytes"] },
] as const;

type Problem = "" | "invalid" | "forbidden" | "rateLimit" | "failure" | "conflict" | "uncertain" | "unverified" | "reloadFailure";

function draftValues(settings: SystemSettings) {
  return Object.fromEntries(settingKeys.map(key => [key, String(settings[key])])) as Record<SettingKey, string>;
}

async function readSettings() {
  const response = await fetch(endpoint, { cache: "no-store", redirect: "error" });
  if (!response.ok) throw await readFailure(response);
  return projectSystemSettings((await response.json()).data);
}

export function SystemSettingsForm({ initial, demo }: { initial: SystemSettings; demo: boolean }) {
  const t = useTranslations("admin.settings");
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(() => draftValues(initial));
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState<"" | "save" | "reload">("");
  const [problem, setProblem] = useState<Problem>("");
  useEffect(() => { setReady(true); }, []);

  const dirty = settingKeys.some(key => draft[key] === "" || Number(draft[key]) !== saved[key]);
  useEffect(() => {
    if (!dirty || demo) return;
    function warn(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = true; }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [demo, dirty]);
  const lowRate = tooFewRequests(Number(draft.requestsPerMinute));
  const needsReload = ["conflict", "uncertain", "unverified", "reloadFailure"].includes(problem);
  const disabled = demo || !ready || !!pending || needsReload;

  function accept(settings: SystemSettings) {
    setSaved(settings);
    setDraft(draftValues(settings));
    setProblem("");
  }

  async function reload() {
    if (demo || !ready || pending) return;
    setPending("reload");
    try {
      accept(await readSettings());
    } catch {
      setProblem("reloadFailure");
    } finally { setPending(""); }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || !dirty || lowRate) return;
    const input = parseSystemSettings({
      revision: saved.revision,
      ...Object.fromEntries(settingKeys.map(key => [key, draft[key] === "" ? null : Number(draft[key])])),
    });
    if (!input) { setProblem("invalid"); return; }
    setPending("save");
    setProblem("");
    try {
      const updated = projectSystemSettings(await browserWrite<SystemSettings>(endpoint, "PATCH", input));
      try {
        const latest = await readSettings();
        if (latest.revision !== updated.revision || settingKeys.some(key => latest[key] !== input[key])) {
          setProblem("conflict");
          return;
        }
        accept(latest);
        notify.success(t("saved"));
      } catch {
        setProblem("unverified");
      }
    } catch (error) {
      const { kind, status, uncertain } = asFailure(error, true);
      setProblem(uncertain ? "uncertain" : status === 429 ? "rateLimit" : kind === "unavailable" ? "failure" : kind);
    } finally { setPending(""); }
  }

  return <form id="system-settings" className="grid min-w-0 gap-5 text-sm" onSubmit={save} autoComplete="off">
    {demo && <p className="text-xs text-[var(--amber)]">{t("preview")}</p>}
    {groups.map(({ title, Icon, fields }) => <section key={title} className="panel min-w-0" aria-labelledby={title + "-heading"}>
      <header className="panel-heading"><h2 id={title + "-heading"} className="section-label"><Icon aria-hidden />{t(title)}</h2></header>
      <p className="px-4 pt-4 text-xs leading-5 text-muted-foreground sm:px-5">{t(`${title}Help`)}</p>
      <fieldset disabled={disabled} className="grid min-w-0 gap-5 p-4 sm:grid-cols-2 sm:p-5 lg:grid-cols-3">
        {fields.map(key => {
          const { min, max, initial } = systemLimits[key];
          const invalid = key === "requestsPerMinute" && lowRate;
          return <div key={key} className="flex min-w-0 flex-col gap-2">
            <label htmlFor={key} className="flex-1">{t(key)}</label>
            <input id={key} name={key} type="number" inputMode="numeric" min={min} max={max} step={1} required
              className="h-11 w-full min-w-0 border border-border bg-background px-3 text-sm tabular-nums hover:border-primary"
              value={draft[key]} aria-describedby={key + "-range"} aria-invalid={invalid}
              onChange={event => { setDraft({ ...draft, [key]: event.target.value }); setProblem(""); }} />
            <span id={key + "-range"} className={invalid ? "text-xs leading-5 text-destructive" : "text-xs leading-5 text-muted-foreground"}>
              {key === "requestsPerMinute" ? t("requestRange", { min: systemLimits.requestsPerMinute.minEnabled, max, initial })
                : t("range", { min, max, initial })}
            </span>
          </div>;
        })}
      </fieldset>
    </section>)}
    <div className="panel flex min-w-0 flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
      <div className="min-w-0 text-xs leading-5">
        {problem ? <p role="alert" className="text-destructive">{t(problem)}</p>
          : <p role="status" className={dirty ? "text-[var(--amber)]" : "break-all text-muted-foreground"}>
            {dirty ? t("unsaved") : t("revision", { revision: saved.revision })}
          </p>}
      </div>
      <div className="flex min-w-0 flex-wrap gap-3">
        {needsReload ? <Button type="button" variant="outline" className="h-11" disabled={!!pending} onClick={reload}>
          <RefreshCw aria-hidden />{t("reload")}
        </Button> : <Button type="button" variant="outline" className="h-11" disabled={disabled}
          onClick={() => { setDraft(draftValues(defaultSystemSettings())); setProblem(""); }}>
          <RotateCcw aria-hidden />{t("restore")}
        </Button>}
        <Button type="submit" className="h-11" disabled={disabled || !dirty || lowRate}>
          <Save aria-hidden />{t(pending === "save" ? "saving" : "save")}
        </Button>
      </div>
    </div>
  </form>;
}
