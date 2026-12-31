/**
 * [INPUT]: 用户输入的个人令牌、保持登录选择和 CSRF 预检结果。
 * [OUTPUT]: 带请求标识的 BFF 会话交换与提交后清空的令牌输入，保留演示入口。
 * [POS]: 登录交互边界，提交按钮显式触发表单事件。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import { useTranslations } from "next-intl";
import { asFailure, csrfToken, readFailure, type WriteFailure } from "@/lib/api/browser-write";
import { RequestFailure, useRetrySeconds } from "./ui/request-failure";
import { useState } from "react";
import Link from "next/link";
import { ArrowRight, Eye, EyeOff, LoaderCircle } from "lucide-react";
import { Button } from "./ui/button";
import { RememberLogin } from "./remember-login";

export function LoginForm({ remote }: { remote: boolean }) {
  const t = useTranslations("auth");
  const [token, setToken] = useState("");
  const [show, setShow] = useState(false);
  const [failure, setFailure] = useState<WriteFailure>();
  const { waiting } = useRetrySeconds(failure?.retryAt);
  const [pending, setPending] = useState(false);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!remote || pending || waiting) return;
    const remember = new FormData(event.currentTarget).has("remember");
    setFailure(undefined);
    setPending(true);
    try {
      const proof = await csrfToken();
      const response = await fetch("/api/auth/session", {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": proof },
        body: JSON.stringify({ token, remember }),
      });
      if (!response.ok) throw await readFailure(response);
      window.location.assign("/");
    } catch (cause) {
      setFailure(asFailure(cause));
      document.getElementById("personal-token")?.focus();
    } finally { setToken(""); setPending(false); }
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
    {failure && <RequestFailure authentication failure={failure} message={[400,401].includes(failure.status) ? t("tokenRejected") : undefined} />}
    <p className="text-xs leading-5 text-muted-foreground">{t("tokenHelp")}</p>
    <RememberLogin disabled={pending} />
    <Button type="submit" disabled={waiting || pending} className="h-11 w-full text-sm">{pending ? <><LoaderCircle className="animate-spin" aria-hidden />{t("opening")}</> : <>{t("openSession")} <ArrowRight aria-hidden /></>}</Button>
  </form>;
}
