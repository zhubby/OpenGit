/**
 * [INPUT]: 仓库短路径、按段解码的标签名与已认证的真实或演示数据。
 * [OUTPUT]: 富文本发布详情、附件下载和维护者编辑表单，草稿允许选择目标。
 * [POS]: P1-B Release 详情路由。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { repositoryParams } from "../../../route-params";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { ReleaseDetail } from "@/components/releases/release-detail";
import { parseReleaseTag } from "@/lib/resource-routes";
import { canMaintainRepository } from "@/lib/repository-settings";
import * as grpc from "@grpc/grpc-js";
import { OpenGitGrpcError } from "@/lib/opengit/grpc";
import { readRepository, webDataMode } from "@/lib/opengit/data-source";
import { readLiveRelease, readReleaseTargets } from "@/lib/releases-live/read";
import type { LiveRelease } from "@/lib/releases-live/contracts";
import { findRelease, type Release } from "@/lib/releases";
import { ReleaseEditor } from "@/components/releases/release-editor";

async function readRelease(owner: string, repo: string, tag: string): Promise<Release | LiveRelease | undefined> {
  if (webDataMode() !== "remote") return findRelease(`${owner}/${repo}`, tag);
  try { return await readLiveRelease(owner, repo, tag); } catch (error) { if (error instanceof OpenGitGrpcError && [grpc.status.UNAUTHENTICATED, grpc.status.PERMISSION_DENIED, grpc.status.NOT_FOUND].includes(error.code)) notFound(); throw error; }
}

export async function generateMetadata({ params }: { params: Promise<{ owner: string; repo: string; tag: string[] }> }) {
  const { owner, repo, tag } = await repositoryParams(params);
  const version = parseReleaseTag(tag);
  if (!version) notFound();
  const item = await readRelease(owner, repo, version);
  if (!item) notFound();
  return { title: (await getTranslations("releases"))("detail_title", {tag: item.tag}) };
}

export default async function ReleasePage({ params }: { params: Promise<{ owner: string; repo: string; tag: string[] }> }) {
  const { owner, repo, tag } = await repositoryParams(params);
  const version = parseReleaseTag(tag);
  if (!version) notFound();
  const item = await readRelease(owner, repo, version);
  if (!item) notFound();
  const detail = <ReleaseDetail item={item} remote={webDataMode() === "remote"} />;
  if (!("key" in item)) return detail;
  const repository = await readRepository(owner, repo);
  if (!repository || repository.archived || !canMaintainRepository(repository.role)) return detail;
  // 引用读取失败时仍能查看发布、下载附件和保留草稿原目标。
  const targets = item.draft
    ? await readReleaseTargets(owner, repo, repository.branch, false).then(data => data.targets, () => [])
    : [];
  return <>
    {detail}
    <section className="panel mt-5">
      <h2 className="panel-heading font-semibold">{(await getTranslations("releases"))("edit_release")}</h2>
      <ReleaseEditor key={item.key} repo={item.repo} item={item} targets={targets} />
    </section>
  </>;
}
