/**
 * [INPUT]: 可见仓库的所有者、名称与当前有效角色。
 * [OUTPUT]: 仓库设置入口和访问权限标签的正式地址。
 * [POS]: 仓库导航、顶栏搜索与设置页共用的入口规则，写入仍由上游鉴权。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import type { Repo } from "./fixtures";

export function canMaintainRepository(role: Repo["role"]) {
  return role === "4" || role === "5";
}

export function repositorySettingsHref(repo: Repo, tab?: "access") {
  const path = `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/settings`;
  return tab === "access" || !canMaintainRepository(repo.role) ? `${path}?tab=access` : path;
}
