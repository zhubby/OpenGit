/**
 * [INPUT]: 当前会话和账号邮箱验证状态。
 * [OUTPUT]: 重新发送邮箱验证动作及状态提示。
 * [POS]: 1.15 账户安全页。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "./ui/button";
export function EmailVerificationSettings() { const t=useTranslations("account"); const [message,setMessage]=useState(""); const [busy,setBusy]=useState(false); async function resend(){setBusy(true);setMessage("");try{const csrf=await fetch("/api/auth/csrf",{cache:"no-store"});const p=await csrf.json() as {data?:{token?:string}};if(!csrf.ok||!p.data?.token)throw new Error();const r=await fetch("/api/auth/resend-verification",{method:"POST",headers:{"x-csrf-token":p.data.token}});const v=await r.json();if(!r.ok)throw new Error();setMessage(v.data?.verified?t("emailAlreadyVerified"):t("emailVerificationSent"));}catch{setMessage(t("emailVerificationFailure"));}finally{setBusy(false);}}return <section className="panel w-full min-w-0" aria-labelledby="email-verification-heading"><header className="panel-heading"><h2 id="email-verification-heading" className="section-label">{t("emailVerification")}</h2></header><div className="space-y-4 p-4 sm:p-6"><p className="text-sm leading-6 text-muted-foreground">{t("emailVerificationHelp")}</p><Button disabled={busy} onClick={resend}>{busy?t("saving"):t("resendEmailVerification")}</Button>{message&&<p role="status" className="text-sm text-primary">{message}</p>}</div></section>; }
