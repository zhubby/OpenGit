/**
 * [INPUT]: 数据源环境、当前会话 Cookie、BFF JSON、Git 作者账号映射、可见仓库及直接上游所有者身份和仓库、Issue、仓库通知与导入通知分页元数据。
 * [OUTPUT]: 受控读取错误与请求标识、演示样例、真实资源和个人主页 HomeSummary，活动按最新五条补充详情，独立读取仓库代码统计和完整趋势样例，代码读取按需保留分页日志及指定父提交补丁，仅将完整 UTF-8 文本按 LF 或 CRLF 切行。
 * [POS]: 服务端组件与真实 OpenGit P0 页面的数据源边界。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { readFailure, type WriteFailure } from "@/lib/api/browser-write";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { status } from "@grpc/grpc-js";
import { cache } from "react";
import { currentSession, secureCookies } from "@/lib/auth/session";
import { isCommitOid } from "@/lib/commit-links";
import type { OpenGitCode } from "./contracts";
import { openGitClient, OpenGitGrpcError } from "./grpc";
import { projectRepositoryCodeStats } from "@/lib/api/opengit";
import { repos as fixtureRepos, type Issue, type Repo } from "@/lib/fixtures";
import type { RepoTree, TreeDirectory, TreeFile, TreeNode } from "@/lib/tree";
import { issuesForRepo as fixtureIssuesForRepo } from "@/lib/issues";
import { inboxPage, notificationPath, type NotificationData, type NotificationRecord } from "@/lib/notifications";
import { describeActivities, latestActivities, repositoryActivity, type ActivityItem } from "@/lib/home-activity";
import { readHomeStats, type HomeStats } from "@/lib/home-stats";
import { organizations as readRemoteOrganizations } from "@/lib/access/data";
import { organizations as fixtureOrganizations } from "@/lib/directory";
import type { IssueAttachment } from "@/lib/issues/attachments";

export type WebDataMode = "fixtures" | "remote";
export type RemoteRepository = { id: string; upstreamId?: string; owner: string; name: string; description?: string; branch?: string; role?: string; version?: string; archived?: boolean; public?: boolean; topics?: string[]; stars?: string; updated?: string; language?: string; lfsObjects?: string; lfsBytes?: string; quota?: string };
export type RemoteRepositoryPage = { repositories: RemoteRepository[] };
type Envelope<T> = { data: T; meta?: { nextAfter?: string } };
export type RemoteIssue = { repo?: string; number: string; kind?: string; title?: string; body?: string; author?: string; state?: string; labels?: string[]; assignee?: string; assignees?: string[]; milestone?: string; version?: string; created?: string; updated?: string; attachments?: IssueAttachment[] };
export type RemoteIssueDetail = { item: RemoteIssue; commentsNext?: string; commentsMore?: boolean; recentComments?: Array<{ id: string; author: string; body: string; replyTo?: string; created?: string; resolved?: boolean }>; timelineIncomplete?: boolean; comments: Array<{ id: string; author: string; body: string; replyTo?: string; created?: string; resolved?: boolean }>; timeline: Array<{ id: string; repo: string; actor: string; action: string; number: string; created: string }>; relations?: Array<{ repo: string; number: string; relation: string; target: string; other: string }> };
export type MergeRequestSummary = { repo: string; number: string; title: string; author: string; state: string; head: string; base: string; updated: string; draft: boolean };
export type RemoteCode = OpenGitCode;
export type RemoteCommit = { oid: string; author: string; authorLogin?: string; created: string; summary: string };
export type HomeSummary = {
  repositories: Repo[];
  recentRepositories: Repo[];
  organizations: HomeOrganization[];
  pendingNotifications: NotificationRecord[];
  pendingNotificationCount: number;
  openIssues: Issue[];
  openIssueCount: number;
  mergeRequests: MergeRequestSummary[];
  openMergeRequestCount: number;
  activities: ActivityItem[];
  stats: HomeStats;
};

export type HomeOrganization = {
  name: string;
  description: string;
  avatarSeed?: string;
};

export class WebDataSourceError extends Error {
  constructor(message: string, readonly status = 503, readonly failure?: WriteFailure) { super(message); this.name = "WebDataSourceError"; }
}

export function webDataMode(): WebDataMode { return process.env.OPENGIT_WEB_DATA_SOURCE === "remote" ? "remote" : "fixtures"; }

function apiOrigin(): URL {
  const raw = process.env.OPENGIT_WEB_API_ORIGIN?.trim() || process.env.WEB_ORIGIN?.trim();
  if (!raw) throw new WebDataSourceError("WEB_ORIGIN is required for remote Web data.");
  let origin: URL;
  try { origin = new URL(raw); } catch { throw new WebDataSourceError("WEB_ORIGIN must be an absolute URL.", 400); }
  if (!["http:", "https:"].includes(origin.protocol) || origin.username || origin.password) throw new WebDataSourceError("WEB_ORIGIN must be a clean HTTP origin.", 400);
  return origin;
}

async function bffEnvelope<T>(path: string): Promise<Envelope<T>> {
  const url = new URL(path, apiOrigin());
  const store = await cookies();
  const sessionName = secureCookies() ? "__Host-opengit_session" : "opengit_session";
  const csrfName = secureCookies() ? "__Host-opengit_csrf" : "opengit_csrf";
  const session = store.get(sessionName)?.value;
  const csrf = store.get(csrfName)?.value;
  const headers = new Headers({ accept: "application/json" });
  if (session) headers.set("cookie", `${sessionName}=${encodeURIComponent(session)}${csrf ? `; ${csrfName}=${encodeURIComponent(csrf)}` : ""}`);
  const response = await fetch(url, { headers, cache: "no-store" }).catch(() => { throw new WebDataSourceError("BFF connection failed."); });
  if (!response.ok) throw new WebDataSourceError(`BFF request failed with HTTP ${response.status}.`, response.status, await readFailure(response));
  const payload: unknown = await response.json().catch(() => null);
  if (!payload || typeof payload !== "object" || !("data" in payload)) throw new WebDataSourceError("BFF returned an invalid JSON envelope.", 502);
  return payload as Envelope<T>;
}

async function bffJson<T>(path: string): Promise<T> { return (await bffEnvelope<T>(path)).data; }

async function readAll<T>(path: string, field: string, pageSize = 200): Promise<T[]> {
  const result: T[] = [];
  let after = "0";
  for (;;) {
    const separator = path.includes("?") ? "&" : "?";
    const page = await bffEnvelope<Record<string, T[]>>(`${path}${separator}limit=${pageSize}&after=${after}`);
    const items = page.data[field];
    if (!Array.isArray(items)) throw new WebDataSourceError("BFF returned an invalid page.", 502);
    result.push(...items);
    if (items.length < pageSize) return result;
    const next = page.meta?.nextAfter;
    if (!next || !/^[1-9][0-9]*$/.test(next) || BigInt(next) > BigInt("9223372036854775807") || BigInt(next) <= BigInt(after)) {
      throw new WebDataSourceError("BFF returned an invalid cursor.", 502);
    }
    after = next;
  }
}

function mapRepository(repository: RemoteRepository): Repo {
  const updated = repository.updated && /^\d+$/.test(repository.updated) ? new Date(Number(repository.updated) * 1000).toISOString() : "";
  const stars = repository.stars && /^\d+$/.test(repository.stars) ? Number(repository.stars) : 0;
  return { id: repository.id, upstreamId: repository.upstreamId, owner: repository.owner, name: repository.name, description: repository.description ?? "", branch: repository.branch ?? "main", role: repository.role, version: repository.version, archived: repository.archived, stars, updated, language: repository.language || "Unknown", visibility: repository.public ? "PUBLIC" : "PRIVATE", lfsObjects: String(repository.lfsObjects ?? "0"), lfsBytes: String(repository.lfsBytes ?? "0"), quota: String(repository.quota ?? "0") };
}

function mapIssue(item: RemoteIssue): Issue {
  if (!/^[1-9][0-9]*$/.test(item.number) || BigInt(item.number) > BigInt("9223372036854775807")) throw new WebDataSourceError("Invalid issue number.", 502);
  return { repo: item.repo ?? "", number: item.number, kind: item.kind === "mr" ? "mr" : "issue", title: item.title ?? "", state: String(item.state ?? "OPEN").toUpperCase() as Issue["state"], author: item.author ?? "", updated: item.updated ?? "", labels: item.labels ?? [], comments: null };
}

function textCode(code: RemoteCode): string { return Buffer.from(code.dataBase64, "base64").toString("utf8"); }
function fileNode(code: RemoteCode): TreeFile {
  const file: TreeFile = { kind: "file", oid: code.oid, lines: [] };
  if (code.truncated) return { ...file, unavailable: "truncated" };
  const bytes = Buffer.from(code.dataBase64, "base64");
  if (bytes.includes(0)) return { ...file, unavailable: "binary" };
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return { ...file, lines: text.split(/\r?\n/) };
  } catch {
    return { ...file, unavailable: "binary" };
  }
}
function parseTree(code: RemoteCode): TreeDirectory {
  const entries: Record<string, TreeNode> = {};
  for (const line of textCode(code).split("\n")) {
    if (!line.trim()) continue;
    const match = /^\d+\s+(blob|tree)\s+([0-9a-f]+)\s+[^\t]*\t(.+)$/.exec(line);
    if (!match) continue;
    const [, kind, oid, name] = match;
    entries[name] = kind === "tree" ? { kind: "directory", entries: {} } : { kind: "file", oid, lines: [] };
  }
  return { kind: "directory", entries };
}

export const readRepositories = cache(async (): Promise<Repo[]> => {
  if (webDataMode() === "fixtures") return fixtureRepos;
  return (await readAll<RemoteRepository>("/api/repos", "repositories")).map(mapRepository);
});

/** 限制单次服务端渲染的跨仓请求并发，保持完整结果和原始顺序。 */
export async function readAcrossRepositories<T>(repositories: Repo[], read: (repo: Repo) => Promise<T>): Promise<T[]> {
  const result = new Array<T>(repositories.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, repositories.length) }, async () => {
    while (next < repositories.length) {
      const index = next++;
      result[index] = await read(repositories[index]);
    }
  }));
  return result;
}

/** 只在展示仓库行时查询偏好，顶栏搜索和单仓页面无需遍历偏好。 */
export async function readRepositoriesWithStars(): Promise<Repo[]> {
  if (webDataMode() === "fixtures") return fixtureRepos;
  const session = await currentSession();
  if (!session) redirect("/login");
  const client = openGitClient();
  const rows = await readAcrossRepositories(await readRepositories(), async repo => {
    try {
      const preference = await client.getPreference(session.token, { repo: repo.id });
      return { ...repo, starred: preference.star === true };
    } catch (error) {
      // 列表读取后被删除或撤权的仓库不再显示。
      if (error instanceof OpenGitGrpcError && [status.PERMISSION_DENIED, status.NOT_FOUND].includes(error.code)) return null;
      throw error;
    }
  });
  return rows.filter(row => row !== null);
}

export async function readRepository(owner: string, name: string): Promise<Repo | undefined> {
  if (webDataMode() === "fixtures") return fixtureRepos.find((item) => item.owner === owner && item.name === name);
  try {
    const data = await bffJson<{ repository: RemoteRepository; preference: { star: boolean; watch: boolean; mute: boolean } }>(`/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`);
    return { ...mapRepository(data.repository), starred: data.preference.star, watched: data.preference.watch, muted: data.preference.mute };
  } catch (error) {
    if (error instanceof WebDataSourceError && [401, 403, 404].includes(error.status)) return undefined;
    throw error;
  }
}
export type RepositoryCodeStats = {
  repo: string;
  branch: string;
  files: string;
  textFiles: string;
  lines: string;
  bytes: string;
  additions: string;
  deletions: string;
  languages: Array<{ language: string; files: string; lines: string; bytes: string }>;
  trend: Array<{ start: string; end: string; additions: string; deletions: string; commits: string }>;
  sampled: boolean;
  truncated: boolean;
};

export async function readRepositoryCodeStats(owner: string, name: string): Promise<RepositoryCodeStats> {
  if (webDataMode() === "fixtures") {
    const repo = fixtureRepos.find(item => item.owner === owner && item.name === name);
    if (!repo) throw new WebDataSourceError("Repository not found.", 404);
    const day = 86400;
    const now = Math.floor(Date.now() / 1000);
    return {
      repo: `${owner}/${name}`, branch: repo.branch, files: "3", textFiles: "3", lines: "128", bytes: "4096",
      additions: "128", deletions: "0", sampled: false, truncated: false,
      languages: [{ language: repo.language, files: "3", lines: "128", bytes: "4096" }],
      trend: Array.from({ length: 13 }, (_, index) => {
        const start = now - (90 - 7 * index) * day;
        return { start: String(start), end: String(Math.min(start + 7 * day, now)),
          additions: index === 0 ? "128" : "0", deletions: "0", commits: index === 0 ? "1" : "0" };
      }),
    };
  }
  const data = await bffJson<{ stats: RepositoryCodeStats }>(`/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/stats`);
  return projectRepositoryCodeStats(data.stats);
}

export async function readIssues(repo: string): Promise<Issue[]> {
  if (webDataMode() === "fixtures") return fixtureIssuesForRepo(repo);
  const [owner, name] = repo.split("/");
  const items = await readAll<RemoteIssue>(`/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues`, "items", 50);
  return items.filter((item) => item.kind !== "mr").map((item) => mapIssue({ ...item, repo }));
}
export async function readMergeRequests(repo: string): Promise<MergeRequestSummary[]> {
  if (webDataMode() === "fixtures") {
    const { mergeRequestsForRepo } = await import("@/lib/reviews");
    return mergeRequestsForRepo(repo).map(item => ({ repo, number: String(item.number), title: item.title, author: item.author, state: item.state, head: item.source, base: item.target, updated: item.updated, draft: false }));
  }
  const [owner, name] = repo.split("/");
  try {
    const items = await readAll<{ number?: string; title?: string; author?: string; state?: string; head?: string; base?: string; updated?: string; draft?: boolean }>(`/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls?state=open`, "items", 50);
    return items.map(item => ({ repo, number: item.number ?? "", title: item.title ?? "", author: item.author ?? "", state: item.state ?? "open", head: item.head ?? "", base: item.base ?? "", updated: item.updated ?? "", draft: item.draft === true }));
  } catch (error) {
    if (error instanceof WebDataSourceError && [401, 403, 404].includes(error.status)) return [];
    throw error;
  }
}

async function readHomeOrganizations(): Promise<HomeOrganization[]> {
  if (webDataMode() === "fixtures") return fixtureOrganizations.map(({ name, description, avatarSeed }) => ({ name, description, avatarSeed }));
  const session = await currentSession();
  if (!session) redirect("/login");
  return readRemoteOrganizations(session.token);
}

/** 仅查询已可见仓库的所有者。Profile 包含停用个人，组织成员目录则不覆盖外部协作者。 */
export async function readRepositoryOwnerKind(repo: Repo): Promise<"organization" | "user" | null> {
  if (webDataMode() === "fixtures") return fixtureOrganizations.some(org => org.name === repo.owner) ? "organization" : "user";
  const session = await currentSession();
  if (!session) redirect("/login");
  try {
    const profile = await openGitClient().profileByLogin(session.token, repo.owner);
    return profile.login === repo.owner ? "user" : null;
  } catch (error) {
    // 仓库外键保证所有者存在，只有明确查无个人时才能判定为组织。
    if (error instanceof OpenGitGrpcError && error.code === status.NOT_FOUND) return "organization";
    if (error instanceof OpenGitGrpcError && error.code === status.PERMISSION_DENIED) return null;
    throw error;
  }
}
export async function readIssueDetail(owner: string, name: string, number: string): Promise<RemoteIssueDetail> {
  return bffJson<RemoteIssueDetail>(`/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${encodeURIComponent(number)}`);
}
export const readNotifications = cache(async (): Promise<NotificationRecord[]> => {
  if (webDataMode() === "fixtures") return (await import("@/lib/fixtures")).notifications;
  const notifications: NotificationRecord[] = [];
  let after = "0";
  while (true) {
    const { data, meta } = await bffEnvelope<NotificationData>(notificationPath(after, true));
    const page = inboxPage(data, after, meta?.nextAfter);
    notifications.push(...page.items);
    if (!page.nextAfter) return notifications;
    after = page.nextAfter;
  }
});
async function readHomeActivity(repositories: Repo[]): Promise<ActivityItem[]> {
  if (webDataMode() === "fixtures") {
    const { homeActivity } = await import("@/lib/fixtures");
    return latestActivities([...homeActivity]);
  }
  const session = await currentSession();
  if (!session) redirect("/login");
  const client = openGitClient();
  const pages = await readAcrossRepositories(repositories, repo => repositoryActivity(client, session.token, repo));
  return describeActivities(client, session.token, pages.flat());
}

export async function readCode(owner: string, name: string, input: { action: string; revision: string; base?: string; path?: string; limit?: number; skip?: number }): Promise<RemoteCode> {
  const query = new URLSearchParams({ action: input.action, revision: input.revision });
  if (input.base) query.set("base", input.base);
  if (input.path) query.set("path", input.path);
  if (input.limit !== undefined) query.set("limit", String(input.limit));
  if (input.skip !== undefined) query.set("skip", String(input.skip));
  return bffJson<RemoteCode>(`/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/code?${query}`);
}
export function parseCommitLog(code: RemoteCode): RemoteCommit[] {
  const lines = textCode(code).split("\n");
  // 每条完整记录以换行结束，截断后的末行不能作为提交展示。
  lines.pop();
  return lines.map(line => {
    const [oid, author, created, ...summary] = line.split("\t");
    if (!isCommitOid(oid) || !/^-?\d+$/.test(created) || !summary.length) {
      throw new WebDataSourceError("Invalid commit log.", 502);
    }
    return { oid, author, authorLogin: code.authorLogins?.[oid], created, summary: summary.join("\t") };
  });
}
export async function readCommitLog(repo: string, revision: string, limit = 200): Promise<RemoteCommit[]> {
  if (webDataMode() === "fixtures") return [];
  const [owner, name] = repo.split("/");
  try {
    const code = await readCode(owner, name, { action: "log", revision, limit });
    return parseCommitLog(code);
  } catch (error) {
    if (error instanceof WebDataSourceError && [401, 403, 404].includes(error.status)) return [];
    throw error;
  }
}

/** 聚合个人主页首屏所需的只读数据，保持跨仓读取的并发上限和权限边界。 */
export async function readHomeSummary(): Promise<HomeSummary> {
  const repositories = await readRepositoriesWithStars();
  const remote = webDataMode() === "remote";
  const [allOpenIssues, allMergeRequests, activities, allNotifications, organizations] = remote
    ? await Promise.all([
      readAcrossRepositories(repositories, repo => readIssues(`${repo.owner}/${repo.name}`)).then(items => items.flat().filter(issue => issue.state === "OPEN")),
      readAcrossRepositories(repositories, repo => readMergeRequests(`${repo.owner}/${repo.name}`)).then(items => items.flat()),
      readHomeActivity(repositories),
      readNotifications(),
      readHomeOrganizations(),
    ])
    : await Promise.all([
      import("@/lib/fixtures").then(({ issues }) => issues.filter(issue => issue.kind !== "mr" && issue.state === "OPEN")),
      readMergeRequests("alice/demo"),
      readHomeActivity(repositories),
      readNotifications(),
      readHomeOrganizations(),
    ]);

  const sortByUpdated = <T extends { updated: string }>(items: T[]) => [...items]
    .map((item, index) => ({ item, index, timestamp: /^\d+$/.test(item.updated) ? Number(item.updated) : Date.parse(item.updated) || 0 }))
    .sort((a, b) => b.timestamp - a.timestamp || a.index - b.index)
    .map(value => value.item);
  const openIssues = sortByUpdated(allOpenIssues).slice(0, 6);
  const mergeRequests = sortByUpdated(allMergeRequests).slice(0, 6);
  const pendingNotifications = allNotifications.filter(item => item.unread).slice(0, 8);
  const recentRepositories = repositories
    .map((repo, index) => ({ repo, index, timestamp: Date.parse(repo.updated) || 0 }))
    .sort((a, b) => b.timestamp - a.timestamp || a.index - b.index)
    .slice(0, 6)
    .map(item => item.repo);

  const stats = await readHomeStats();

  return {
    repositories,
    recentRepositories,
    organizations,
    pendingNotifications,
    pendingNotificationCount: allNotifications.filter(item => item.unread).length,
    openIssues,
    openIssueCount: allOpenIssues.length,
    mergeRequests,
    openMergeRequestCount: allMergeRequests.filter(item => item.state.toLowerCase() === "open" && !item.draft).length,
    activities,
    stats,
  };
}
export async function readRemoteTree(owner: string, name: string, revision: string, path: string[] = []): Promise<RepoTree> {
  const code = await readCode(owner, name, { action: "tree", revision, path: path.join("/") });
  const root = parseTree(code);
  return { previewPath: [], roots: { [revision]: root } };
}
export async function readRemoteFile(owner: string, name: string, revision: string, path: string[]): Promise<TreeFile> {
  return fileNode(await readCode(owner, name, { action: "file", revision, path: path.join("/") }));
}

export async function readRemoteRefs(owner: string, name: string): Promise<string[]> {
  const code = await readCode(owner, name, { action: "refs", revision: "" });
  return textCode(code).split("\n").map((line) => line.trim().split(/\s+/, 2)[0] ?? "").filter((ref) => ref.startsWith("refs/heads/")).map((ref) => ref.slice("refs/heads/".length));
}

export async function readRemoteRefOids(owner: string, name: string): Promise<Record<string, string>> {
  const code = await readCode(owner, name, { action: "refs", revision: "" });
  return Object.fromEntries(textCode(code).split("\n").flatMap(line => {
    const [ref, oid] = line.trim().split(/\s+/, 2);
    return ref?.startsWith("refs/heads/") && /^[0-9a-f]{40}$/.test(oid ?? "")
      ? [[ref.slice("refs/heads/".length), oid] as [string, string]] : [];
  }));
}
