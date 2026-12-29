/**
 * [INPUT]: 已认证用户 Cookie、仓库路径和页面解码后的原始标签名。
 * [OUTPUT]: 发布摘要、附件详情和真实 Git 目标，创建时排除已有发布占用的标签。
 * [POS]: 发布服务端页面数据入口，真实模式不回退演示数据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readCode } from "@/lib/opengit/data-source";
import { releaseTargets } from "./targets";
import { currentSession } from "@/lib/auth/session";
import { openGitClient, OpenGitGrpcError } from "@/lib/opengit/grpc";
import * as grpc from "@grpc/grpc-js";
import { projectAsset, projectRelease } from "./contracts";
async function releaseList(owner: string, name: string) {
  const session = await currentSession(); if (!session) throw new OpenGitGrpcError(grpc.status.UNAUTHENTICATED);
  const repo = `${owner}/${name}`; const client = openGitClient();
  const result = await client.listReleases(session.token, { repo });
  const releases = Array.isArray(result.releases) ? result.releases as Record<string, unknown>[] : [];
  return { session, client, repo, releases: releases.map(item => projectRelease(item, repo)) };
}

export async function readRecentReleases(owner: string, name: string) {
  // ListReleases 已按发布时间倒序排列。维护者可见的草稿仍只在发布管理页展示。
  const { releases } = await releaseList(owner, name);
  return releases.filter(item => !item.draft).slice(0, 3);
}

export async function readLiveReleases(owner: string, name: string) {
  const { session, client, repo, releases } = await releaseList(owner, name);
  for (const release of releases) {
    const response = await client.listAssets(session.token, { repo, tag: release.tag });
    release.assets = Array.isArray(response.assets) ? response.assets.map(asset => projectAsset(asset)) : [];
  }
  return releases;
}
export async function readLiveRelease(owner: string, name: string, tag: string) {
  const session = await currentSession(); if (!session) throw new OpenGitGrpcError(grpc.status.UNAUTHENTICATED);
  const repo = `${owner}/${name}`; const client = openGitClient();
  const item = await client.getRelease(session.token, { repo, tag });
  const release = projectRelease(item, repo);
  const assets = await client.listAssets(session.token, { repo, tag });
  release.assets = Array.isArray(assets.assets) ? assets.assets.map(asset => projectAsset(asset)) : [];
  return release;
}

export async function readReleaseTargets(owner: string, name: string, branch: string, creating: boolean) {
  const [code, usedTags] = await Promise.all([
    readCode(owner, name, { action: "refs", revision: "" }),
    creating ? releaseList(owner, name).then(({ releases }) => releases.map(item => item.tag)) : [],
  ]);
  const refs = Buffer.from(code.dataBase64, "base64").toString("utf8");
  return { targets: releaseTargets(refs, branch, usedTags), usedTags };
}
