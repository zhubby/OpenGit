/**
 * [INPUT]: 仓库短路径、按段解码的标签名与已认证的真实或演示数据。
 * [OUTPUT]: 双语发布详情与真实附件下载入口，上游故障显式传播。
 * [POS]: P1-B Release 详情路由。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { repositoryParams } from "../../../route-params";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { ReleaseDetail } from "@/components/releases/release-detail";
import { isSafeTreePath } from "@/lib/tree";
import * as grpc from "@grpc/grpc-js";
import { OpenGitGrpcError } from "@/lib/opengit/grpc";
import { webDataMode } from "@/lib/opengit/data-source";
import { readLiveRelease } from "@/lib/releases-live/read";
import { findRelease } from "@/lib/releases";
import { ReleaseEditor } from "@/components/releases/release-editor";
import type { LiveRelease } from "@/lib/releases-live/contracts";

async function readRelease(owner: string, repo: string, tag: string) {
  if (webDataMode() !== "remote") return findRelease(`${owner}/${repo}`, tag);
  try { return await readLiveRelease(owner, repo, tag); } catch (error) { if (error instanceof OpenGitGrpcError && [grpc.status.UNAUTHENTICATED, grpc.status.PERMISSION_DENIED, grpc.status.NOT_FOUND].includes(error.code)) notFound(); throw error; }
}

export async function generateMetadata({ params }: { params: Promise<{ owner: string; repo: string; tag: string[] }> }) {
  const { owner, repo, tag } = await repositoryParams(params);
  if (!isSafeTreePath(tag)) notFound();
  const item = await readRelease(owner, repo, tag.join("/"));
  if (!item) notFound();
  return { title: (await getTranslations("releases"))("detail_title", {tag: item.tag}) };
}

export default async function ReleasePage({ params }: { params: Promise<{ owner: string; repo: string; tag: string[] }> }) {
  const { owner, repo, tag } = await repositoryParams(params);
  if (!isSafeTreePath(tag)) notFound();
  const item = await readRelease(owner, repo, tag.join("/"));
  if (!item) notFound();
  return <>{webDataMode() === "remote" && <ReleaseEditor repo={`${owner}/${repo}`} item={item as LiveRelease} />}<ReleaseDetail item={item} remote={webDataMode() === "remote"} /></>;
}
