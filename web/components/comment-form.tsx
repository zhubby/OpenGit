/**
 * [INPUT]: Repository issue path and authenticated Web session.
 * [OUTPUT]: CSRF-protected idempotent Issue comment submission.
 * [POS]: P0 Issue collaboration control.
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import { useRouter } from "next/navigation";
import { FormEvent, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";

export function CommentForm({ owner, repo, number }: { owner: string; repo: string; number: string }) {
  const router = useRouter();
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!body.trim()) return;
    setPending(true);
    setError("");
    try {
      const csrf = await fetch("/api/auth/csrf", { cache: "no-store" });
      const csrfPayload = await csrf.json() as { data?: { token?: string } };
      const token = csrfPayload.data?.token;
      if (!csrf.ok || !token) throw new Error("Unable to start a secure request.");
      const response = await fetch(`/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${encodeURIComponent(number)}/comments`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": token, "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify({ body: body.trim() }),
      });
      const payload = await response.json().catch(() => null) as { error?: { message?: string } } | null;
      if (!response.ok) throw new Error(payload?.error?.message || "Comment could not be added.");
      setBody("");
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Comment could not be added.");
    } finally {
      setPending(false);
    }
  }

  return <form className="border-t border-border p-4" onSubmit={submit}>
    <label htmlFor="issue-comment" className="sr-only">Comment on issue</label>
    <textarea id="issue-comment" value={body} onChange={(event) => setBody(event.target.value)} rows={4} maxLength={8192} placeholder="Write a comment" className="w-full resize-y border border-border bg-background p-3 text-sm leading-6 focus:border-primary focus:outline-none" />
    {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
    <div className="mt-3 flex justify-end"><Button type="submit" disabled={pending || !body.trim()}>{pending ? <><LoaderCircle className="animate-spin" aria-hidden />Posting…</> : "Comment"}</Button></div>
  </form>;
}
