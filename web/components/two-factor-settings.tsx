/**
 * [INPUT]: 本人会话、当前密码与 TOTP 或恢复码。
 * [OUTPUT]: 已确认的启用状态和剩余数量，成功设置后清除密钥并一次性显示恢复码。
 * [POS]: 账户安全页，状态读取失败或写入结果不明时只允许重新核对。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { asFailure, browserWrite, type WriteFailure } from "@/lib/api/browser-write";
import { readResource } from "@/lib/api/recovery";
import { Button } from "./ui/button";
import { RequestFailure, useRetrySeconds } from "./ui/request-failure";

const field = "h-10 w-full min-w-0 border border-border bg-background px-3 text-sm focus:border-primary focus:outline-none";
const endpoint = "/api/account/two-factor";
type Status = { enabled: boolean; recoveryCodesRemaining: string };
type Setup = { secret: string; otpauthUri: string };

export function TwoFactorSettings() {
  const t = useTranslations("account");
  const auth = useTranslations("auth");
  const common = useTranslations("common");
  const [status, setStatus] = useState<Status>();
  const [setup, setSetup] = useState<Setup>();
  const [recovery, setRecovery] = useState<string[]>([]);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [failure, setFailure] = useState<WriteFailure>();
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const { waiting } = useRetrySeconds(failure?.retryAt);
  const disabled = busy || waiting || !status;

  useEffect(() => {
    let current = true;
    readResource<Status>(endpoint).then(
      value => { if (current) setStatus(value); },
      cause => { if (current) setFailure(asFailure(cause)); },
    );
    return () => { current = false; };
  }, [revision]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!status || disabled) return;
    setBusy(true);
    setFailure(undefined);
    try {
      if (status.enabled) {
        await browserWrite(endpoint, "DELETE", { password, code });
        setStatus({ enabled: false, recoveryCodesRemaining: "0" });
        setRecovery([]);
      } else if (setup) {
        const result = await browserWrite<{ codes: string[] }>(endpoint, "PUT", { code });
        setSetup(undefined);
        setRecovery(result.codes);
        setStatus({ enabled: true, recoveryCodesRemaining: String(result.codes.length) });
      } else {
        setSetup(await browserWrite<Setup>(endpoint, "POST", { password }));
      }
    } catch (cause) {
      const problem = asFailure(cause, true);
      if (problem.uncertain || problem.kind === "forbidden" || problem.status === 412) {
        setStatus(undefined);
        setRecovery([]);
        setSetup(undefined);
      }
      setFailure(problem);
    } finally {
      setPassword("");
      setCode("");
      setBusy(false);
    }
  }

  return <section className="panel w-full min-w-0" aria-labelledby="two-factor-heading">
    <header className="panel-heading"><h2 id="two-factor-heading" className="section-label">{t("twoFactor")}</h2></header>
    <div className="space-y-4 p-4 sm:p-6" aria-busy={busy || (!status && !failure)}>
      {status && <form onSubmit={submit} className="space-y-4">
        <p role="status" className="text-sm text-muted-foreground">{status.enabled
          ? t("twoFactorEnabled", { remaining: status.recoveryCodesRemaining }) : t("twoFactorDisabled")}</p>
        {recovery.length > 0 && <div className="space-y-2 text-sm">
          <p>{t("saveRecoveryCodes")}</p>
          <pre className="overflow-auto border border-border p-3 text-xs">{recovery.join("\n")}</pre>
        </div>}
        {setup ? <div className="space-y-3 break-all text-xs">
          <p>{t("twoFactorSecret")} <code>{setup.secret}</code></p>
          <p>{setup.otpauthUri}</p>
        </div> : <label className="block space-y-1 text-sm">
          <span>{t("twoFactor")} · {auth("currentPassword")}</span>
          <input className={field} type="password" autoComplete="current-password" required disabled={disabled}
            value={password} onChange={event => setPassword(event.target.value)} />
        </label>}
        {(setup || status.enabled) && <label className="block space-y-1 text-sm">
          <span>{setup ? auth("twoFactorCode") : t("twoFactorCode")}</span>
          <input className={field} autoComplete="one-time-code" required disabled={disabled} inputMode={setup ? "numeric" : "text"}
            maxLength={setup ? 6 : 19} value={code} onChange={event => setCode(event.target.value)} />
        </label>}
        <Button type="submit" className="h-auto min-h-10 max-w-full whitespace-normal" disabled={disabled || (!setup && !password) || ((!!setup || status.enabled) && !code)}>
          {t(status.enabled ? "twoFactorDisable" : setup ? "twoFactorConfirm" : "twoFactorBegin")}
        </Button>
      </form>}
      {failure && <RequestFailure failure={failure} message={t("twoFactorFailure")} />}
      {failure && !status && failure.kind !== "forbidden" &&
        <Button disabled={waiting} onClick={() => { setFailure(undefined); setRevision(value => value + 1); }}>{common("refresh")}</Button>}
    </div>
  </section>;
}
