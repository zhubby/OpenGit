/**
 * [INPUT]: 已认证用户 Cookie、仓库路径和已编码标签键。
 * [OUTPUT]: 概览只读已发布摘要，完整列表和详情另取附件，保持上游可见性规则。
 * [POS]: 发布服务端页面数据入口，真实模式不回退演示数据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { currentSession } from "@/lib/auth/session";
import { openGitClient, OpenGitGrpcError } from "@/lib/opengit/grpc";
import * as grpc from "@grpc/grpc-js";
import { decodeReleaseKey, projectAsset, projectRelease } from "./contracts";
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
export async function readLiveRelease(owner: string, name: string, key: string) {
  const tag = decodeReleaseKey(key); if (!tag) throw new OpenGitGrpcError(grpc.status.NOT_FOUND);
  const session = await currentSession(); if (!session) throw new OpenGitGrpcError(grpc.status.UNAUTHENTICATED);
  const repo = `${owner}/${name}`; const client = openGitClient();
  const item = await client.getRelease(session.token, { repo, tag });
  const release = projectRelease(item, repo);
  const assets = await client.listAssets(session.token, { repo, tag });
  release.assets = Array.isArray(assets.assets) ? assets.assets.map(asset => projectAsset(asset)) : [];
  return release;
}
