/**
 * [INPUT]: 用户输入的个人令牌、保持登录选择和 CSRF 预检结果。
 * [OUTPUT]: 真实 BFF 会话交换与提交后清空的令牌输入，保留演示入口。
 * [POS]: 登录交互边界，提交按钮显式触发表单事件。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import { useTranslations } from "next-intl";
import { FormFailure } from "@/i18n/errors";
import { useState } from "react";
import Link from "next/link";
import { ArrowRight, Eye, EyeOff, LoaderCircle } from "lucide-react";
import { Button } from "./ui/button";
import { RememberLogin } from "./remember-login";

export function LoginForm({ remote }: { remote: boolean }) {
  const t = useTranslations("auth");
  const [token, setToken] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!remote) return;
    const remember = new FormData(event.currentTarget).has("remember");
    setError(""); setPending(true);
    try {
      const csrf = await fetch("/api/auth/csrf", { cache: "no-store" });
      const csrfBody = await csrf.json() as { data?: { token?: string } };
      if (!csrf.ok || !csrfBody.data?.token) throw new FormFailure(t("secureError"));
      const response = await fetch("/api/auth/session", {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": csrfBody.data.token },
        body: JSON.stringify({ token, remember }),
      });
      if (!response.ok) throw new FormFailure(t("tokenRejected"));
      setToken("");
      window.location.assign("/");
    } catch (cause) {
      setError(cause instanceof FormFailure ? cause.message : t("sessionError"));
    } finally { setPending(false); }
  }

  if (!remote) return <div className="space-y-4">
    <label htmlFor="example-token" className="section-label text-muted-foreground">{t("sampleToken")}</label>
    <div className="flex items-center border border-border bg-background p-1 focus-within:border-primary">
      <input id="example-token" value="demo_alice" autoComplete="off" readOnly type={show ? "text" : "password"}
        className="min-w-0 flex-1 bg-transparent px-3 text-sm focus:outline-none" />
      <Button variant="ghost" aria-pressed={show} onClick={() => setShow(!show)}>
        {show ? <EyeOff aria-hidden /> : <Eye aria-hidden />}{show ? t("hide") : t("show")}
      </Button>
    </div>
    <p className="text-xs leading-5 text-muted-foreground">{t("preview")}</p>
    <Button asChild className="h-11 w-full text-sm"><Link href="/">{t("openDemo")} <ArrowRight aria-hidden /></Link></Button>
  </div>;

  return <form className="space-y-4" onSubmit={submit}>
    <label htmlFor="personal-token" className="section-label text-muted-foreground">{t("personalToken")}</label>
    <div className="flex items-center border border-border bg-background p-1 focus-within:border-primary">
      <input id="personal-token" value={token} onChange={(event) => setToken(event.target.value)} autoComplete="off" required minLength={1}
        type={show ? "text" : "password"} className="min-w-0 flex-1 bg-transparent px-3 text-sm focus:outline-none" />
      <Button type="button" variant="ghost" aria-pressed={show} onClick={() => setShow(!show)}>
        {show ? <EyeOff aria-hidden /> : <Eye aria-hidden />}{show ? t("hide") : t("show")}
      </Button>
    </div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <p className="text-xs leading-5 text-muted-foreground">{t("tokenHelp")}</p>
    <RememberLogin disabled={pending} />
    <Button type="submit" disabled={pending} className="h-11 w-full text-sm">{pending ? <><LoaderCircle className="animate-spin" aria-hidden />{t("opening")}</> : <>{t("openSession")} <ArrowRight aria-hidden /></>}</Button>
  </form>;
}
