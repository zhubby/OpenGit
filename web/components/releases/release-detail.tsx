/**
 * [INPUT]: 真实或演示 Release、说明、草稿状态和完整附件摘要。
 * [OUTPUT]: 双语富文本发布详情、返回发布列表的短链接以及带 API 键的附件下载入口。
 * [POS]: P1-B Release 详情页面，不返回二进制内容。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

"use client";

import { repositoryPath } from "@/lib/resource-routes";
import { useTranslations } from "next-intl";
import { DisplayTime } from "@/components/localized-data";
import Link from "next/link";
import { Archive, Check, Download, FileArchive, Fingerprint } from "lucide-react";
import { releaseRouteKey } from "@/lib/releases-live/contracts";
import type { Release } from "@/lib/releases";
import { RichText } from "@/components/rich-text/content";
import { Button } from "@/components/ui/button";
import { useState } from "react";

export function ReleaseDetail({ item, remote = false }: { item: Release & { draft?: boolean }; remote?: boolean }) {
  const t = useTranslations("releases");
  const [notes, setNotes] = useState<{ body: string; commits: Array<{ oid: string; message: string }> } | null>(null);
  const [provenance, setProvenance] = useState<{ oid: string; verified: boolean; signer: string; fingerprint: string } | null>(null);
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const key = releaseRouteKey(item.tag); const base = `/api/repos/${item.repo.split("/").map(encodeURIComponent).join("/")}/releases/${key}`;
  async function csrf() { const response = await fetch("/api/auth/csrf", { cache: "no-store" }); const body = await response.json(); if (!response.ok || typeof body.data?.token !== "string") throw new Error(); return body.data.token as string; }
  async function loadNotes() { setBusy(true); setError(""); try { const response = await fetch(`${base}/notes`, { cache: "no-store" }); if (!response.ok) throw new Error(); const body = await response.json(); setNotes({ body: String(body.data.body ?? ""), commits: Array.isArray(body.data.commits) ? body.data.commits : [] }); } catch { setError("Unable to generate release notes."); } finally { setBusy(false); } }
  async function loadProvenance() { setBusy(true); setError(""); try { const response = await fetch(`${base}/provenance`, { cache: "no-store" }); if (!response.ok) throw new Error(); const body = await response.json(); setProvenance({ oid: String(body.data.oid ?? ""), verified: body.data.verified === true, signer: String(body.data.signature?.signer ?? ""), fingerprint: String(body.data.signature?.fingerprint ?? "") }); } catch { setError("Unable to load release provenance."); } finally { setBusy(false); } }
  async function removeAsset(name: string) { if (!window.confirm(`Delete asset ${name}?`)) return; setBusy(true); setError(""); try { const response = await fetch(`${base}/assets/${releaseRouteKey(name)}`, { method: "DELETE", headers: { "x-csrf-token": await csrf() } }); if (!response.ok) throw new Error(); window.location.reload(); } catch { setError("Unable to delete asset."); } finally { setBusy(false); } }
  async function removeRelease() { if (!window.confirm(`Delete release ${item.tag}?`)) return; setBusy(true); setError(""); try { const response = await fetch(base, { method: "DELETE", headers: { "x-csrf-token": await csrf() } }); if (!response.ok) throw new Error(); window.location.href = `${item.repo}/releases`; } catch { setError("Unable to delete release."); } finally { setBusy(false); } }
  return <>
    <Link href={`${repositoryPath(item.repo)}/releases`} className="terminal-link inline-flex items-center gap-2">{t("all_releases")}</Link>
    <div className="my-5 [overflow-wrap:anywhere]"><div className="flex flex-wrap items-center gap-3"><h1 className="font-pixel text-4xl font-semibold">{item.title}</h1><code className="border border-primary px-2 py-1 text-sm text-primary">{item.tag}</code></div><p className="mt-3 text-xs text-muted-foreground">{t("published_by", {author: item.author})} · <DisplayTime value={item.created} />{item.prerelease ? t("preview_channel") : t("stable_channel")}</p></div>
    <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div className="grid min-w-0 grid-cols-1 gap-5"><article className="panel"><div className="panel-heading"><h2 className="section-label"><Archive size={16} aria-hidden />{t("release_notes")}</h2><span className="text-xs text-muted-foreground">{remote ? t(item.draft ? "draft" : "live_release") : t("p1_read_only_demo")}</span></div><div className="min-w-0"><RichText body={item.body} /></div>{remote && <div className="flex flex-wrap gap-2 border-t border-border p-4"><Button size="sm" variant="outline" disabled={busy} onClick={() => void loadNotes()}>Generate notes</Button><Button size="sm" variant="outline" disabled={busy} onClick={() => void loadProvenance()}>Provenance</Button>{item.draft && <Button size="sm" variant="destructive" disabled={busy} onClick={() => void removeRelease()}>Delete release</Button>}</div>}{error && <p role="alert" className="p-4 text-xs text-destructive">{error}</p>}{notes && <div className="border-t border-border p-4"><p className="mb-2 text-xs font-semibold">Generated notes</p><p className="whitespace-pre-wrap text-sm">{notes.body}</p>{notes.commits.length > 0 && <p className="mt-3 text-xs text-muted-foreground">{notes.commits.length} commits included.</p>}</div>}{provenance && <div className="border-t border-border p-4 text-xs"><p className={provenance.verified ? "text-primary" : "text-[var(--amber)]"}>{provenance.verified ? "Verified provenance" : "Unverified provenance"}</p><p className="mt-2 break-all font-mono">{provenance.oid}</p>{provenance.signer && <p className="mt-1">{provenance.signer} · {provenance.fingerprint}</p>}</div>}</article><section className="panel" aria-label={t("release_assets")}><div className="panel-heading"><h2 className="section-label"><FileArchive size={16} aria-hidden />{t("assets")}</h2><span className="text-xs text-muted-foreground">{t("files_count", {count: item.assets.length})}</span></div>{item.assets.map((asset) => <div key={asset.name} className="flex flex-wrap items-center gap-3 border-b border-border p-4 last:border-b-0"><FileArchive size={16} className="text-primary" aria-hidden /><span className="min-w-0 flex-1"><code className="block break-all text-[13px]">{asset.name}</code><span className="mt-1 block text-xs text-muted-foreground">{asset.size}{remote ? " B" : ""} · {asset.mediaType}</span></span>{remote ? <><Button size="sm" variant="outline" asChild><a href={`/api/repos/${item.repo}/releases/${releaseRouteKey(item.tag)}/assets/${releaseRouteKey(asset.name)}`}><Download aria-hidden />{t("download")}</a></Button>{item.draft && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void removeAsset(asset.name)}>Delete</Button>}</> : <Button size="sm" variant="outline" disabled title={t("asset_downloads_are_unavailable_in_this_demo")}><Download aria-hidden /> {t("download")}</Button>}</div>)}</section></div>
      <aside className="grid min-w-0 grid-cols-1 gap-5"><section className="panel"><div className="panel-heading"><h2 className="section-label"><Fingerprint size={16} aria-hidden />{t("integrity")}</h2></div><div className="p-5 text-xs leading-6 text-muted-foreground"><p className="flex items-center gap-2 text-primary"><Check size={14} aria-hidden /> {t("sha_256_available")}</p><p className="mt-3">{t(remote ? "full_digest_description" : "each_asset_includes_a_short_display_fingerprint_the_production_downl")}{remote && item.assets.map(asset => <code key={asset.name} className="mt-3 block break-all">{asset.name}<br />{asset.sha256}</code>)}</p></div></section><section className="panel p-5"><p className="text-xs leading-6 text-muted-foreground">{t(remote ? "download_verified" : "downloads_are_disabled_in_the_prototype_the_future_bff_will_return_b")}</p></section></aside>
    </div>
  </>;
}
