/**
 * [INPUT]: 真实或演示 Release、说明、草稿状态和完整附件摘要。
 * [OUTPUT]: 双语发布详情、附件下载、来源证明及删除结果待核对时的只读入口。
 * [POS]: 发布详情交互，附件变化局部重读，删除请求不自动重放。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

"use client";

import { useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Archive, Check, Download, FileArchive, Fingerprint } from "lucide-react";
import { repositoryPath } from "@/lib/resource-routes";
import { releaseRouteKey } from "@/lib/releases-live/contracts";
import type { Release } from "@/lib/releases";
import { asFailure, browserWrite, type WriteFailure } from "@/lib/api/browser-write";
import { readResource } from "@/lib/api/recovery";
import { DisplayTime } from "@/components/localized-data";
import { RichText } from "@/components/rich-text/content";
import { Button } from "@/components/ui/button";
import { RequestFailure, useRetrySeconds } from "@/components/ui/request-failure";

type Operation = "notes" | "provenance" | "asset" | "release";
type Notes = { body: string; commits: Array<{ oid: string; message: string }> };
type Provenance = { oid: string; verified: boolean; signature: { signer: string; fingerprint: string } };

export function ReleaseDetail({ item, remote = false }: { item: Release & { draft?: boolean }; remote?: boolean }) {
  const t = useTranslations("releases");
  const router = useRouter();
  const [refreshing, refresh] = useTransition();
  const [notes, setNotes] = useState<Notes>();
  const [provenance, setProvenance] = useState<Provenance>();
  const [error, setError] = useState<{ operation: Operation; failure: WriteFailure }>();
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const { waiting } = useRetrySeconds(error?.failure.retryAt);
  const locked = pending || refreshing || waiting || !!error?.failure.uncertain;
  const list = `${repositoryPath(item.repo)}/releases`;
  const base = `/api/repos/${item.repo.split("/").map(encodeURIComponent).join("/")}/releases/${releaseRouteKey(item.tag)}`;
  const assetPath = (name: string) => `${base}/assets/${releaseRouteKey(name)}`;

  function checkResult(operation: Operation) {
    if (operation === "release") {
      // 列表按当前权限重新读取，不能把不可见直接认作已删除。
      window.location.assign(list);
    } else {
      refresh(() => {
        router.refresh();
        setError(undefined);
      });
    }
  }

  async function run(operation: Operation, name?: string) {
    if (busy.current || locked) return;
    if (operation === "asset" && (!name || !window.confirm(t("confirm_delete_asset", { name })))) return;
    if (operation === "release" && !window.confirm(t("confirm_delete_release", { tag: item.tag }))) return;
    busy.current = true;
    setPending(true);
    setError(undefined);
    try {
      if (operation === "notes") setNotes(await readResource<Notes>(`${base}/notes`));
      else if (operation === "provenance") setProvenance(await readResource<Provenance>(`${base}/provenance`));
      else {
        await browserWrite(name ? assetPath(name) : base, "DELETE", undefined);
        checkResult(operation);
      }
    } catch (cause) {
      setError({ operation, failure: asFailure(cause, operation === "asset" || operation === "release") });
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  if (error?.failure.kind === "forbidden" && error.failure.code !== "CSRF_REQUIRED") {
    return <RequestFailure failure={error.failure} />;
  }
  const feedback = error && <div className="grid min-w-0 grid-cols-1 gap-2 p-4">
    <RequestFailure failure={error.failure}
      onRetry={error.operation === "notes" || error.operation === "provenance" ? () => void run(error.operation) : undefined} />
    {error.failure.uncertain && <Button size="sm" variant="outline" disabled={waiting || refreshing}
      onClick={() => checkResult(error.operation)}>{t("check_result")}</Button>}
  </div>;

  return <>
    <Link href={list} className="terminal-link inline-flex items-center gap-2">{t("all_releases")}</Link>
    <div className="my-5 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="font-pixel text-4xl font-semibold">{item.title}</h1>
        <code className="border border-primary px-2 py-1 text-sm text-primary">{item.tag}</code>
      </div>
      <p className="mt-3 text-xs text-muted-foreground">{t("published_by", { author: item.author })} · <DisplayTime value={item.created} />{item.prerelease ? t("preview_channel") : t("stable_channel")}</p>
    </div>
    <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div className="grid min-w-0 grid-cols-1 gap-5">
        <article className="panel">
          <div className="panel-heading">
            <h2 className="section-label"><Archive size={16} aria-hidden />{t("release_notes")}</h2>
            <span className="text-xs text-muted-foreground">{remote ? t(item.draft ? "draft" : "live_release") : t("p1_read_only_demo")}</span>
          </div>
          <div className="min-w-0"><RichText body={item.body} /></div>
          {remote && <div className="flex flex-wrap gap-2 border-t border-border p-4">
            <Button size="sm" variant="outline" disabled={locked} onClick={() => void run("notes")}>{t("generate_notes")}</Button>
            <Button size="sm" variant="outline" disabled={locked} onClick={() => void run("provenance")}>{t("provenance")}</Button>
            {item.draft && <Button size="sm" variant="destructive" disabled={locked} onClick={() => void run("release")}>{t("delete_release")}</Button>}
          </div>}
          {error?.operation !== "asset" && feedback}
          {notes && <div className="border-t border-border p-4 [overflow-wrap:anywhere]">
            <p className="mb-2 text-xs font-semibold">{t("generated_notes")}</p>
            <p className="whitespace-pre-wrap text-sm">{notes.body}</p>
            {notes.commits.length > 0 && <p className="mt-3 text-xs text-muted-foreground">{t("commits_count", { count: notes.commits.length })}</p>}
          </div>}
          {provenance && <div className="border-t border-border p-4 text-xs [overflow-wrap:anywhere]">
            <p className={provenance.verified ? "text-primary" : "text-[var(--amber)]"}>{t(provenance.verified ? "provenance_verified" : "provenance_unverified")}</p>
            <p className="mt-2 break-all font-mono">{provenance.oid}</p>
            {provenance.signature.signer && <p className="mt-1">{provenance.signature.signer} · {provenance.signature.fingerprint}</p>}
          </div>}
        </article>
        <section className="panel" aria-label={t("release_assets")}>
          <div className="panel-heading">
            <h2 className="section-label"><FileArchive size={16} aria-hidden />{t("assets")}</h2>
            <span className="text-xs text-muted-foreground">{t("files_count", { count: item.assets.length })}</span>
          </div>
          {error?.operation === "asset" && feedback}
          {item.assets.map(asset => <div key={asset.name} className="flex flex-wrap items-center gap-3 border-b border-border p-4 last:border-b-0">
            <FileArchive size={16} className="text-primary" aria-hidden />
            <span className="min-w-0 flex-1 basis-36 [overflow-wrap:anywhere]">
              <code className="block break-all text-[13px]">{asset.name}</code>
              <span className="mt-1 block text-xs text-muted-foreground">{asset.size}{remote ? " B" : ""} · {asset.mediaType}</span>
            </span>
            {remote ? <>
              <Button size="sm" variant="outline" asChild><a href={assetPath(asset.name)}><Download aria-hidden />{t("download")}</a></Button>
              {item.draft && <Button size="sm" variant="ghost" disabled={locked} onClick={() => void run("asset", asset.name)}>{t("delete_asset")}</Button>}
            </> : <Button size="sm" variant="outline" disabled title={t("asset_downloads_are_unavailable_in_this_demo")}><Download aria-hidden /> {t("download")}</Button>}
          </div>)}
        </section>
      </div>
      <aside className="grid min-w-0 grid-cols-1 gap-5">
        <section className="panel">
          <div className="panel-heading"><h2 className="section-label"><Fingerprint size={16} aria-hidden />{t("integrity")}</h2></div>
          <div className="p-5 text-xs leading-6 text-muted-foreground">
            <p className="flex items-center gap-2 text-primary"><Check size={14} aria-hidden /> {t("sha_256_available")}</p>
            <p className="mt-3">{t(remote ? "full_digest_description" : "each_asset_includes_a_short_display_fingerprint_the_production_downl")}
              {remote && item.assets.map(asset => <code key={asset.name} className="mt-3 block break-all">{asset.name}<br />{asset.sha256}</code>)}
            </p>
          </div>
        </section>
        <section className="panel p-5"><p className="text-xs leading-6 text-muted-foreground">{t(remote ? "download_verified" : "downloads_are_disabled_in_the_prototype_the_future_bff_will_return_b")}</p></section>
      </aside>
    </div>
  </>;
}
