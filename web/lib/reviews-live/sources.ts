/**
 * [INPUT]: 目标仓库和当前会话可见的仓库列表。
 * [OUTPUT]: 可作为 MR 来源的当前仓库和直接 Fork，当前仓库排在最前面。
 * [POS]: 列表入口与新建页共享的来源筛选，创建时仍由上游复核写权限和派生关系。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { Repo } from "@/lib/fixtures";

export function mergeSources(target: Repo, visible: Repo[]): string[] {
  if (target.archived) return [];
  const sources = Number(target.role) >= 3 ? [`${target.owner}/${target.name}`] : [];
  if (target.id) {
    for (const repo of visible) {
      if (repo.upstreamId === target.id && !repo.archived && Number(repo.role) >= 3) {
        sources.push(`${repo.owner}/${repo.name}`);
      }
    }
  }
  return sources;
}
