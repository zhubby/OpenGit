/**
 * [INPUT]: 当前会话、CSRF 证明与界面语言。
 * [OUTPUT]: 安全注销及可重试的翻译错误提示。
 * [POS]: 远端工作区账户菜单。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
export function LogoutButton() {
  const t = useTranslations("common");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  async function logout() {
    setPending(true); setError(false);
    try {
      const csrf = await fetch("/api/auth/csrf", { cache: "no-store" });
      const payload = await csrf.json() as { data?: { token?: string } };
      if (!csrf.ok || !payload.data?.token) throw new Error();
      const response = await fetch("/api/auth/logout", { method: "POST", headers: { "x-csrf-token": payload.data.token } });
      if (!response.ok) throw new Error();
      window.location.assign("/login");
    } catch { setError(true); }
    finally { setPending(false); }
  }
  return <><Button type="button" variant="ghost" className="w-full justify-start p-2" onClick={logout} disabled={pending}>
    {pending && <LoaderCircle className="animate-spin" aria-hidden />}{t(pending ? "loggingOut" : "logout")}
  </Button>{error && <p role="alert" className="p-2 text-xs text-destructive">{t("logoutError")}</p>}</>;
}
