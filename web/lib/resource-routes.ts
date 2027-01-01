/**
 * [INPUT]: OpenGit 所有者名、仓库名、发布标签及已解码的页面路径段。
 * [OUTPUT]: 生成并严格解析唯一短地址，仅对与现有系统路径冲突的所有者或发布名称转义，保留 admin/repositories 管理路径及 admin/mail 普通仓库路径。
 * [POS]: 页面、客户端导航和搜索结果共用，不改变 API 与 Git 地址。
 * [PROTOCOL]: 新增系统路径时同步检查 Rust 搜索链接、路由规范及回归。
 */

// ~ 不属于 OpenGit 名称字符。只在实际冲突的层级使用，避免同一资源有两个地址。
const reservedPrefixes = new Set(["api", "docs", "users", "orgs", "repos", "projects"]);
const reservedPages = new Set([
  "login", "register", "activate", "forgot-password", "reset-password", "verify-email", "search", "notifications", "stars", "explore", "new", "organizations",
  "favicon.ico", "ridge.svg",
]);
const reservedPairs = new Set([
  "new/import", "organizations/new", "admin/health", "admin/settings", "admin/projects", "admin/repositories", "admin/organizations", "admin/users", "admin/operations",
  "account/preferences", "account/security", "account/ssh-keys", "account/credentials",
  "account/notifications", "account/interface", "account/audit", "account/tokens",
  "brand/opengit-logo.png", "brand/opengit-logo.svg", "brand/opengit-logo-64.png", "brand/opengit-logo-128.png",
  "licenses/react-bits.md",
]);

function ownerSegment(owner: string, repo?: string) {
  const escape = reservedPrefixes.has(owner) || (repo === undefined
    ? reservedPages.has(owner)
    : reservedPairs.has(owner + "/" + repo));
  return escape ? "~" + owner : owner;
}

export const organizationTabs = ["settings", "notifications", "members", "teams"] as const;
export type OrganizationTab = typeof organizationTabs[number];

export function isOrganizationTab(value: unknown): value is OrganizationTab {
  return organizationTabs.some(tab => tab === value);
}

export function ownerHref(name: string, tab?: OrganizationTab) {
  if (pathPart(name) !== name) throw new Error("Invalid owner name");
  const path = "/" + ownerSegment(name);
  return tab ? path + "?tab=" + tab : path;
}

export function repositoryHref(owner: string, name: string) {
  if (pathPart(owner) !== owner || pathPart(name) !== name) throw new Error("Invalid repository name");
  return "/" + ownerSegment(owner, name) + "/" + name;
}

export function repositoryPath(fullName: string) {
  const [owner, repo, ...rest] = fullName.split("/");
  if (!owner || !repo || rest.length) throw new Error("Invalid repository name");
  return repositoryHref(owner, repo);
}

export function releaseHref(fullName: string, tag: string) {
  const segments = tag.split("/");
  if (!isSafeTreePath(segments) || tag.includes("~")) throw new Error("Invalid release tag");
  return repositoryPath(fullName) + "/releases/" + (tag === "new" ? "~new" : segments.map(encodeURIComponent).join("/"));
}

export function parseReleaseTag(segments: string[]) {
  if (!isSafeTreePath(segments)) return null;
  const tag = segments.join("/");
  if (tag === "~new") return "new";
  return !tag || tag === "new" || tag.includes("~") ? null : tag;
}

export function pathPart(value: string): string | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value) || value.endsWith(".") || value.includes("..")) return null;
  return value.toLowerCase();
}

export function parseOwnerSegment(segment: string, repo?: string): string | null {
  const name = segment.startsWith("~") ? segment.slice(1) : segment;
  if (pathPart(name) !== name || (repo !== undefined && pathPart(repo) !== repo)) return null;
  return segment === ownerSegment(name, repo) ? name : null;
}

export function isSafeTreePath(path: string[]): boolean {
  // Next.js 已对每个段做过 URL 解码，此处拒绝分隔符和控制字符。
  return path.every((segment) => (
    segment.length > 0 && segment !== "." && segment !== ".."
    && !/[\\/\p{Cc}]/u.test(segment)
  ));
}
