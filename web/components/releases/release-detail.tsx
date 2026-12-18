/**
 * [INPUT]: 一个只读 Release、说明和资产摘要。
 * [OUTPUT]: 发布说明、校验摘要、资产名称和禁用下载预览。
 * [POS]: P1-B Release 详情页面，不返回二进制内容。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import Link from "next/link";
import { Archive, Check, Download, FileArchive, Fingerprint } from "lucide-react";
import type { Release } from "@/lib/releases";
import { Button } from "@/components/ui/button";

export function ReleaseDetail({ item }: { item: Release }) {
  return <>
    <Link href={`/repos/${item.repo}/releases`} className="terminal-link inline-flex items-center gap-2">← All releases</Link>
    <div className="my-5"><div className="flex flex-wrap items-center gap-3"><h1 className="font-pixel text-4xl font-semibold">{item.title}</h1><code className="border border-primary px-2 py-1 text-sm text-primary">{item.tag}</code></div><p className="mt-3 text-xs text-muted-foreground">Published by {item.author} · {item.created}{item.prerelease ? " · preview channel" : " · stable channel"}</p></div>
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div className="grid gap-5"><article className="panel"><div className="panel-heading"><h2 className="section-label"><Archive size={16} aria-hidden />Release notes</h2><span className="text-xs text-muted-foreground">P1 read-only demo</span></div><div className="whitespace-pre-line p-5 text-sm leading-7">{item.body}</div></article><section className="panel" aria-label="Release assets"><div className="panel-heading"><h2 className="section-label"><FileArchive size={16} aria-hidden />Assets</h2><span className="text-xs text-muted-foreground">{item.assets.length} files</span></div>{item.assets.map((asset) => <div key={asset.name} className="flex flex-wrap items-center gap-3 border-b border-border p-4 last:border-b-0"><FileArchive size={16} className="text-primary" aria-hidden /><span className="min-w-0 flex-1"><code className="block break-all text-[13px]">{asset.name}</code><span className="mt-1 block text-xs text-muted-foreground">{asset.size} · {asset.mediaType}</span></span><Button size="sm" variant="outline" disabled title="Asset downloads are unavailable in this demo"><Download aria-hidden /> Download</Button></div>)}</section></div>
      <aside className="grid gap-5"><section className="panel"><div className="panel-heading"><h2 className="section-label"><Fingerprint size={16} aria-hidden />Integrity</h2></div><div className="p-5 text-xs leading-6 text-muted-foreground"><p className="flex items-center gap-2 text-primary"><Check size={14} aria-hidden /> SHA-256 available</p><p className="mt-3">Each asset includes a short display fingerprint. The production download endpoint returns the full digest in response metadata.</p></div></section><section className="panel p-5"><p className="text-xs leading-6 text-muted-foreground">Downloads are disabled in the prototype. The future BFF will return bytes with a safe filename and content checksum.</p></section></aside>
    </div>
  </>;
}
