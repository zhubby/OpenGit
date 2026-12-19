/**
 * [INPUT]: User-supplied personal token and CSRF bootstrap state.
 * [OUTPUT]: Real BFF session exchange with a clearly separated demo mode.
 * [POS]: Login interaction boundary.
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowRight, Eye, EyeOff, LoaderCircle } from "lucide-react";
import { Button } from "./ui/button";

export function LoginForm({ remote }: { remote: boolean }) {
  const [token, setToken] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!remote) return;
    setError(""); setPending(true);
    try {
      const csrf = await fetch("/api/auth/csrf", { cache: "no-store" });
      const csrfBody = await csrf.json() as { data?: { token?: string } };
      if (!csrf.ok || !csrfBody.data?.token) throw new Error("Unable to start a secure session.");
      const response = await fetch("/api/auth/session", {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": csrfBody.data.token },
        body: JSON.stringify({ token }),
      });
      const body = await response.json() as { error?: { message?: string } };
      if (!response.ok) throw new Error(body.error?.message || "The token was rejected.");
      window.location.assign("/");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to open a session.");
    } finally { setPending(false); }
  }

  if (!remote) return <div className="space-y-4">
    <label htmlFor="example-token" className="section-label text-muted-foreground">Sample personal token</label>
    <div className="flex items-center border border-border bg-background p-1 focus-within:border-primary">
      <input id="example-token" value="demo_alice" autoComplete="off" readOnly type={show ? "text" : "password"}
        className="min-w-0 flex-1 bg-transparent px-3 text-sm focus:outline-none" />
      <Button variant="ghost" aria-pressed={show} onClick={() => setShow(!show)}>
        {show ? <EyeOff aria-hidden /> : <Eye aria-hidden />}{show ? "Hide" : "Show"}
      </Button>
    </div>
    <p className="text-xs leading-5 text-muted-foreground">This preview uses sample data. Set the remote data-source flag to sign in with OpenGit.</p>
    <Button asChild className="h-11 w-full text-sm"><Link href="/">Open demo workspace <ArrowRight aria-hidden /></Link></Button>
  </div>;

  return <form className="space-y-4" onSubmit={submit}>
    <label htmlFor="personal-token" className="section-label text-muted-foreground">OpenGit personal token</label>
    <div className="flex items-center border border-border bg-background p-1 focus-within:border-primary">
      <input id="personal-token" value={token} onChange={(event) => setToken(event.target.value)} autoComplete="off" required minLength={1}
        type={show ? "text" : "password"} className="min-w-0 flex-1 bg-transparent px-3 text-sm focus:outline-none" />
      <Button type="button" variant="ghost" aria-pressed={show} onClick={() => setShow(!show)}>
        {show ? <EyeOff aria-hidden /> : <Eye aria-hidden />}{show ? "Hide" : "Show"}
      </Button>
    </div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <p className="text-xs leading-5 text-muted-foreground">The token is exchanged server-side and is never returned to the browser.</p>
    <Button disabled={pending} className="h-11 w-full text-sm">{pending ? <><LoaderCircle className="animate-spin" aria-hidden />Opening session…</> : <>Open session <ArrowRight aria-hidden /></>}</Button>
  </form>;
}
