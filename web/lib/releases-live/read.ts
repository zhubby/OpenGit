/**
 * [INPUT]: 已认证用户 Cookie、仓库路径和已编码标签键。
 * [OUTPUT]: 真实发布列表与详情，错误显式传播并保持上游可见性规则。
 * [POS]: 发布服务端页面数据入口，真实模式不回退演示数据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { currentSession } from "@/lib/auth/session";
import { openGitClient, OpenGitGrpcError } from "@/lib/opengit/grpc";
import * as grpc from "@grpc/grpc-js";
import { decodeReleaseKey, projectAsset, projectRelease } from "./contracts";
export async function readLiveReleases(owner: string, name: string) {
  const session = await currentSession(); if (!session) throw new OpenGitGrpcError(grpc.status.UNAUTHENTICATED);
  const repo = `${owner}/${name}`; const client = openGitClient();
  const result = await client.listReleases(session.token, { repo });
  const releases = Array.isArray(result.releases) ? result.releases as Record<string, unknown>[] : [];
  const output = [];
  for (const item of releases) {
    const release = projectRelease(item, repo);
    const response = await client.listAssets(session.token, { repo, tag: release.tag });
    release.assets = Array.isArray(response.assets) ? response.assets.map(asset => projectAsset(asset)) : [];
    output.push(release);
  }
  return output;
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
