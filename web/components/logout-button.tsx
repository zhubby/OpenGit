/**
 * [INPUT]: Current Web session and CSRF cookie.
 * [OUTPUT]: Revoked server session and navigation to the login page.
 * [POS]: Remote workspace account menu.
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import { useState } from "react";
import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";

export function LogoutButton() {
  const [pending, setPending] = useState(false);

  async function logout() {
    setPending(true);
    try {
      const csrf = await fetch("/api/auth/csrf", { cache: "no-store" });
      const payload = await csrf.json() as { data?: { token?: string } };
      const token = payload.data?.token;
      if (!csrf.ok || !token) throw new Error("Unable to start a secure request.");
      const response = await fetch("/api/auth/logout", { method: "POST", headers: { "x-csrf-token": token } });
      if (!response.ok) throw new Error("Logout failed.");
      window.location.assign("/login");
    } finally {
      setPending(false);
    }
  }

  return <Button type="button" variant="ghost" className="w-full justify-start p-2" onClick={logout} disabled={pending}>
    {pending ? <LoaderCircle className="animate-spin" aria-hidden /> : null}
    {pending ? "Signing out…" : "Sign out"}
  </Button>;
}
