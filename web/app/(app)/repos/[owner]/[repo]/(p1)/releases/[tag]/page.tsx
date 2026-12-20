/**
 * [INPUT]: 仓库 owner、repo、base64url 标签键和静态 Release 数据。
 * [OUTPUT]: 当前语言的页面标题、只读发布详情与安全资产摘要。
 * [POS]: P1-B Release 详情路由。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { ReleaseDetail } from "@/components/releases/release-detail";
import { findRelease } from "@/lib/releases";

export async function generateMetadata({ params }: { params: Promise<{ owner: string; repo: string; tag: string }> }) {
  const { owner, repo, tag } = await params;
  const item = findRelease(`${owner}/${repo}`, tag);
  if (!item) notFound();
  return { title: (await getTranslations("releases"))("detail_title", {tag: item.tag}) };
}

export default async function ReleasePage({ params }: { params: Promise<{ owner: string; repo: string; tag: string }> }) {
  const { owner, repo, tag } = await params;
  const item = findRelease(`${owner}/${repo}`, tag);
  if (!item) notFound();
  return <ReleaseDetail item={item} />;
}
