/**
 * [INPUT]: 根级 GitHub 风格兼容路径、当前 Web 数据源和会话。
 * [OUTPUT]: 已确认的用户、组织或仓库 canonical 路径，未知或不安全路径返回 null。
 * [POS]: 兼容入口的解析边界，只负责资源确认和 canonical URL 生成，不复制页面权限逻辑。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { status } from "@grpc/grpc-js";
import { currentSession } from "@/lib/auth/session";
import { getMembers, getOrganization, organizations as fixtureOrganizations } from "@/lib/directory";
import { pathPart } from "@/lib/api/opengit";
import { organizations as readRemoteOrganizations } from "@/lib/access/data";
import { OpenGitGrpcError } from "@/lib/opengit/grpc";
import { readPublicProfile } from "@/lib/account/public-profile";
import { readRepository, webDataMode } from "@/lib/opengit/data-source";
import { releaseRouteKey } from "@/lib/releases-live/contracts";

const RESERVED_ROOT_SEGMENTS = new Set([
  "login", "register", "activate", "search", "notifications", "stars", "account", "admin", "docs",
  "repos", "orgs", "users", "api", "_next", "favicon.ico",
]);

const REPOSITORY_SUFFIXES = new Set([
  "issues", "issues/new", "pulls", "releases", "access", "settings", "commits", "tree", "commit",
]);

type AliasResource = { kind: "user" | "organization" | "repository"; path: string };

function canonical(kind: AliasResource["kind"], segments: string[]): string {
  const prefix = kind === "user" ? "users" : kind === "organization" ? "orgs" : "repos";
  return `/${prefix}/${segments.map(encodeURIComponent).join("/")}`;
}

function validSegment(value: string): string | null {
  return pathPart(value);
}

function fixtureUserExists(login: string): boolean {
  if (fixtureOrganizations.some(organization => (getMembers(organization.name) ?? []).some(member => member.login === login))) return true;
  return false;
}

async function resolveHandle(handle: string): Promise<AliasResource | null> {
  const normalized = validSegment(handle);
  if (!normalized || RESERVED_ROOT_SEGMENTS.has(normalized)) return null;

  if (webDataMode() !== "remote") {
    if (getOrganization(normalized)) return { kind: "organization", path: canonical("organization", [normalized]) };
    if (fixtureUserExists(normalized)) return { kind: "user", path: canonical("user", [normalized]) };
    return null;
  }

  const session = await currentSession();
  if (!session) return null;
  try {
    const visibleOrganizations = await readRemoteOrganizations(session.token);
    if (visibleOrganizations.some(organization => organization.name.toLowerCase() === normalized)) {
      return { kind: "organization", path: canonical("organization", [normalized]) };
    }
    await readPublicProfile(session.token, normalized);
    return { kind: "user", path: canonical("user", [normalized]) };
  } catch (error) {
    if (error instanceof OpenGitGrpcError && [status.NOT_FOUND, status.PERMISSION_DENIED, status.UNAUTHENTICATED].includes(error.code)) return null;
    throw error;
  }
}

function validRepositorySuffix(suffix: string[]): boolean {
  if (suffix.length === 0) return true;
  if (suffix.length === 1) return REPOSITORY_SUFFIXES.has(suffix[0]);
  if (suffix.length === 2 && ["issues", "pulls"].includes(suffix[0])) return /^\d+$/.test(suffix[1]) || suffix[1] === "new" && suffix[0] === "issues";
  if (suffix.length >= 2 && suffix[0] === "releases") return suffix.slice(1).every(segment => segment.length > 0 && !segment.includes("..") && !segment.includes("\\"));
  if (suffix.length === 2 && suffix[0] === "commit") return /^[0-9a-f]{40}$/.test(suffix[1]);
  if (suffix[0] === "tree") return suffix.slice(1).every(segment => segment.length > 0 && !segment.includes("..") && !segment.includes("\\"));
  return false;
}

export async function resolveRouteAlias(segments: string[]): Promise<AliasResource | null> {
  if (segments.length === 1) return resolveHandle(segments[0]);
  if (segments.length < 2) return null;

  const owner = validSegment(segments[0]);
  const name = validSegment(segments[1]);
  // Reserved names protect their explicit root routes (for example `/admin` and
  // `/search`). Once a repository name follows, the path is unambiguous and may
  // still refer to a valid owner with one of those names.
  if (!owner || !name || !validRepositorySuffix(segments.slice(2))) return null;
  if (!(await readRepository(owner, name))) return null;
  const suffix = segments.slice(2);
  if (suffix[0] === "releases" && suffix.length >= 2) {
    // GitHub-style tags are readable strings. OpenGit's canonical route uses
    // a reversible Base64url key so tags containing slashes remain one segment.
    suffix.splice(1, suffix.length - 1, releaseRouteKey(suffix.slice(1).join("/")));
  }
  return { kind: "repository", path: canonical("repository", [owner, name, ...suffix]) };
}
