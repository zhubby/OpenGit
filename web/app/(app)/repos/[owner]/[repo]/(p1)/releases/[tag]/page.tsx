/**
 * [INPUT]: 仓库 owner、repo、base64url 标签键和静态 Release 数据。
 * [OUTPUT]: 只读发布详情与安全资产摘要，未知标签返回 404。
 * [POS]: P1-B Release 详情路由。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { notFound } from "next/navigation";
import { ReleaseDetail } from "@/components/releases/release-detail";
import { findRelease } from "@/lib/releases";

export default async function ReleasePage({ params }: { params: Promise<{ owner: string; repo: string; tag: string }> }) {
  const { owner, repo, tag } = await params;
  const item = findRelease(`${owner}/${repo}`, tag);
  if (!item) notFound();
  return <ReleaseDetail item={item} />;
}
