/**
 * [INPUT]: 当前仓库、维护权限和用户确认的完整仓库名。
 * [OUTPUT]: Fork、同步、转移和仓库生命周期的双语反馈，结果不明时只读核对。
 * [POS]: 仓库设置常规分区，由 Core 复核每个动作的权限。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import Link from "next/link";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { asFailure, browserWrite, readFailure, type WriteFailure } from "@/lib/api/browser-write";
import { pathPart, repositoryHref } from "@/lib/resource-routes";
import { RequestFailure } from "./ui/request-failure";
import { Button } from "./ui/button";

type Repository = { owner: string; name: string; deleted?: string; upstreamId?: string; role?: string };
type Operation = "fork" | "sync" | "transfer" | "delete" | "restore" | "purge";
const field = "min-h-11 min-w-0 border border-border bg-background px-3 text-sm";

export function RepositoryLifecycle({ repository }: { repository: Repository }) {
  const router = useRouter();
  const t = useTranslations("repository");
  const path = `${repository.owner}/${repository.name}`;
  const [owner, setOwner] = useState("");
  const [newOwner, setNewOwner] = useState("");
  const [name, setName] = useState(`${repository.name}-fork`);
  const [confirm, setConfirm] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState<WriteFailure>();
  const [checked, setChecked] = useState<Repository>();
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const blocked = pending || error?.uncertain;

  async function submit(action: Operation) {
    if (blocked || busy.current) return;
    const destructive = action === "delete" || action === "restore" || action === "purge";
    if (destructive && confirm !== path) return;
    busy.current = true;
    setPending(true); setMessage(""); setError(undefined);
    const targetOwner = pathPart(owner || repository.owner);
    const targetName = pathPart(name);
    try {
      const input = destructive ? { action, confirm } : action === "fork" ? { owner: owner || repository.owner, name }
        : action === "transfer" ? { owner: newOwner } : {};
      const result = await browserWrite<{ repository: Repository }>(`/api/repos/${path}/${destructive ? "lifecycle" : action}`, "POST", input);
      if (action === "delete" || action === "purge") router.push("/explore");
      else if (action === "fork") router.push(repositoryHref(result.repository.owner, result.repository.name));
      else {
        setMessage(t(action === "transfer" ? "lifecycle_requested" : action === "sync" ? "lifecycle_synced" : "lifecycle_restored"));
        router.refresh();
      }
    } catch (cause) {
      const failure = asFailure(cause, true);
      setError(failure);
      if (failure.uncertain) {
        // 读不到仓库也可能是授权变化。只有用户能进一步核实删除或转移结果。
        const target = action === "fork" && targetOwner && targetName ? targetOwner + "/" + targetName : path;
        try {
          const response = await fetch(`/api/repos/${target}`, { cache: "no-store" });
          if (!response.ok) throw await readFailure(response);
          setChecked((await response.json()).data.repository);
        } catch { setChecked(undefined); }
      }
    } finally {
      if (destructive) setConfirm("");
      busy.current = false; setPending(false);
    }
  }
  const confirmName = t("lifecycle_confirm", { name: path });
  return <section className="panel min-w-0 p-5" aria-busy={pending}>
    <h2 className="text-lg font-semibold">{t("lifecycle_title")}</h2>
    <p className="mt-1 text-sm text-muted-foreground">{t("lifecycle_hint")}</p>
    <fieldset disabled={blocked} className="mt-5 grid min-w-0 gap-5">
      <div className="grid min-w-0 gap-2 border-b border-border pb-5">
        <h3 className="font-semibold">{t("lifecycle_fork")}</h3>
        <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
          <input value={owner} onChange={event => setOwner(event.target.value)} aria-label={t("lifecycle_fork_owner")} placeholder={t("lifecycle_fork_owner")} className={field} />
          <input value={name} onChange={event => setName(event.target.value)} aria-label={t("lifecycle_fork_name")} placeholder={t("lifecycle_fork_name")} className={field} />
          <Button disabled={!name} onClick={() => void submit("fork")}>{t("lifecycle_fork")}</Button>
        </div>
        {repository.upstreamId && <Button variant="outline" onClick={() => void submit("sync")}>{t("lifecycle_sync")}</Button>}
      </div>
      <div className="grid min-w-0 gap-2 border-b border-border pb-5">
        <h3 className="font-semibold">{t("lifecycle_transfer")}</h3>
        <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
          <input value={newOwner} onChange={event => setNewOwner(event.target.value)} aria-label={t("lifecycle_owner")} placeholder={t("lifecycle_owner")} className={field} />
          <Button variant="outline" disabled={!newOwner} onClick={() => void submit("transfer")}>{t("lifecycle_transfer")}</Button>
        </div>
      </div>
      <div className="grid min-w-0 gap-2">
        <h3 className="font-semibold text-destructive">{t("lifecycle_danger")}</h3>
        <label className="grid min-w-0 gap-2 break-all text-xs">{confirmName}
          <input value={confirm} onChange={event => setConfirm(event.target.value)} placeholder={confirmName} className={field} />
        </label>
        <div className="flex flex-wrap gap-2">
          <Button variant="destructive" disabled={confirm !== path} onClick={() => void submit("delete")}>{t("lifecycle_delete")}</Button>
          {repository.deleted && <Button disabled={confirm !== path} onClick={() => void submit("restore")}>{t("lifecycle_restore")}</Button>}
          <Button variant="destructive" disabled={confirm !== path} onClick={() => void submit("purge")}>{t("lifecycle_purge")}</Button>
        </div>
      </div>
    </fieldset>
    {(pending || message) && <p role="status" className="mt-3 text-xs text-muted-foreground">{pending ? t("saving") : message}</p>}
    {error && <RequestFailure failure={error} />}
    {error?.uncertain && <Link className="terminal-link mt-2 block break-all" href={checked ? repositoryHref(checked.owner, checked.name) : "/explore"}>
      {checked ? t("inspect_repository", { name: checked.owner + "/" + checked.name }) : t("all_repositories")}
    </Link>}
  </section>;
}
