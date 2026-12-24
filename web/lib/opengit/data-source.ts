/**
 * [INPUT]: 数据源环境、当前会话 Cookie、BFF JSON 和仓库、Issue 与通知分页元数据。
 * [OUTPUT]: 演示样例、真实资源和个人主页 HomeSummary，按需读取本人星标、分页日志及指定父提交的补丁，源码按 LF 或 CRLF 切行。
 * [POS]: 服务端组件与真实 OpenGit P0 页面的数据源边界。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { status } from "@grpc/grpc-js";
import { cache } from "react";
import { currentSession } from "@/lib/auth/session";
import { isCommitOid } from "@/lib/commit-links";
import { openGitClient, OpenGitGrpcError } from "./grpc";
import { repos as fixtureRepos, type Event, type Issue, type Repo } from "@/lib/fixtures";
import type { RepoTree, TreeDirectory, TreeFile, TreeNode } from "@/lib/tree";
import { issuesForRepo as fixtureIssuesForRepo } from "@/lib/issues";
import { notificationCursor, notificationFromRemote, type RemoteNotice, type NotificationRecord } from "@/lib/notifications";

export type WebDataMode = "fixtures" | "remote";
export type RemoteRepository = { id: string; owner: string; name: string; description?: string; branch?: string; role?: string; version?: string; archived?: boolean; internal?: boolean; topics?: string[]; stars?: string; updated?: string; language?: string };
export type RemoteRepositoryPage = { repositories: RemoteRepository[] };
type Envelope<T> = { data: T; meta?: { nextAfter?: string } };
export type RemoteIssue = { repo?: string; number: string; kind?: string; title?: string; body?: string; author?: string; state?: string; labels?: string[]; assignee?: string; assignees?: string[]; milestone?: string; version?: string; created?: string; updated?: string };
export type RemoteIssueDetail = { item: RemoteIssue; commentsNext?: string; commentsMore?: boolean; recentComments?: Array<{ id: string; author: string; body: string; replyTo?: string; created?: string }>; timelineIncomplete?: boolean; comments: Array<{ id: string; author: string; body: string; replyTo?: string; created?: string }>; timeline: Array<{ id: string; repo: string; actor: string; action: string; number: string; created: string }> };
export type MergeRequestSummary = { repo: string; number: string; title: string; author: string; state: string; head: string; base: string; updated: string; draft: boolean };
export type RemoteCode = { dataBase64: string; truncated: boolean; oid: string };
export type RemoteCommit = { oid: string; author: string; created: string; summary: string };
export type HomeSummary = {
  repositories: Repo[];
  recentRepositories: Repo[];
  pendingNotifications: NotificationRecord[];
  pendingNotificationCount: number;
  openIssues: Issue[];
  openIssueCount: number;
  mergeRequests: MergeRequestSummary[];
  openMergeRequestCount: number;
  activities: Event[];
  contributionDays: number[];
};

export class WebDataSourceError extends Error {
  constructor(message: string, readonly status = 503) { super(message); this.name = "WebDataSourceError"; }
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
  const sessionName = process.env.NODE_ENV === "production" ? "__Host-opengit_session" : "opengit_session";
  const csrfName = process.env.NODE_ENV === "production" ? "__Host-opengit_csrf" : "opengit_csrf";
  const session = store.get(sessionName)?.value;
  const csrf = store.get(csrfName)?.value;
  const headers = new Headers({ accept: "application/json" });
  if (session) headers.set("cookie", `${sessionName}=${encodeURIComponent(session)}${csrf ? `; ${csrfName}=${encodeURIComponent(csrf)}` : ""}`);
  const response = await fetch(url, { headers, cache: "no-store" });
  if (!response.ok) throw new WebDataSourceError(`BFF request failed with HTTP ${response.status}.`, response.status);
  const payload: unknown = await response.json();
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
  return { id: repository.id, owner: repository.owner, name: repository.name, description: repository.description ?? "", branch: repository.branch ?? "main", role: repository.role, version: repository.version, archived: repository.archived, stars, updated, language: repository.language || "Unknown", visibility: repository.internal ? "INTERNAL" : "PRIVATE" };
}

function mapIssue(item: RemoteIssue): Issue {
  if (!/^[1-9][0-9]*$/.test(item.number) || BigInt(item.number) > BigInt("9223372036854775807")) throw new WebDataSourceError("Invalid issue number.", 502);
  return { repo: item.repo ?? "", number: item.number, kind: item.kind === "mr" ? "mr" : "issue", title: item.title ?? "", state: String(item.state ?? "OPEN").toUpperCase() as Issue["state"], author: item.author ?? "", updated: item.updated ?? "", labels: item.labels ?? [], comments: null };
}

function decodeBase64(value: string): Uint8Array {
  return Uint8Array.from(Buffer.from(value, "base64"));
}
function textCode(code: RemoteCode): string { return Buffer.from(decodeBase64(code.dataBase64)).toString("utf8"); }
function fileNode(code: RemoteCode): TreeFile { return { kind: "file", oid: code.oid, lines: textCode(code).split(/\r?\n/) }; }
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
    const data = await bffJson<{ repository: RemoteRepository; preference: { star: boolean } }>(`/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`);
    return { ...mapRepository(data.repository), starred: data.preference.star };
  } catch (error) {
    if (error instanceof WebDataSourceError && [401, 403, 404].includes(error.status)) return undefined;
    throw error;
  }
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
export async function readIssueDetail(owner: string, name: string, number: string): Promise<RemoteIssueDetail> {
  return bffJson<RemoteIssueDetail>(`/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${encodeURIComponent(number)}`);
}
export const readNotifications = cache(async (): Promise<NotificationRecord[]> => {
  if (webDataMode() === "fixtures") return (await import("@/lib/fixtures")).notifications;
  const notifications: NotificationRecord[] = [];
  let after = "0";
  while (true) {
    const response = await bffJson<{ notifications: RemoteNotice[] }>(`/api/notifications?${new URLSearchParams({ after, limit: "50", unread: "true" })}`);
    const items = response.notifications.map(notificationFromRemote);
    notifications.push(...items);
    // BFF 的后续游标等于最后返回的通知 ID，严格检查顺序再续读。
    const next = notificationCursor(items, after, items.at(-1)?.id);
    if (next === null) return notifications;
    after = next;
  }
});
export async function readEvents(repo?: string): Promise<Event[]> {
  if (webDataMode() === "fixtures") return (await import("@/lib/fixtures")).events.filter((event) => !repo || event.repo === repo);
  if (!repo) return [];
  const [owner, name] = repo.split("/");
  const page = await bffJson<{ events: Array<{ id: string; repo: string; actor: string; action: string; number: string; created: string }> }>(`/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/events/history?limit=200`);
  return page.events.map((event) => ({ id: event.id, repo, actor: event.actor, action: event.action, number: event.number && event.number !== "0" ? event.number : undefined, created: new Date(Number(event.created) * 1000).toISOString() }));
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
    return { oid, author, created, summary: summary.join("\t") };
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
  const account = remote ? await currentSession() : null;
  const [allOpenIssues, allMergeRequests, allActivities, allNotifications] = remote
    ? await Promise.all([
      readAcrossRepositories(repositories, repo => readIssues(`${repo.owner}/${repo.name}`)).then(items => items.flat().filter(issue => issue.state === "OPEN")),
      readAcrossRepositories(repositories, repo => readMergeRequests(`${repo.owner}/${repo.name}`)).then(items => items.flat()),
      readAcrossRepositories(repositories, repo => readEvents(`${repo.owner}/${repo.name}`)).then(items => items.flat().sort((a, b) => b.created.localeCompare(a.created))),
      readNotifications(),
    ])
    : await Promise.all([
      import("@/lib/fixtures").then(({ issues }) => issues.filter(issue => issue.kind !== "mr" && issue.state === "OPEN")),
      readMergeRequests("alice/demo"),
      readEvents(),
      readNotifications(),
    ]);

  const sortByUpdated = <T extends { updated: string }>(items: T[]) => [...items]
    .map((item, index) => ({ item, index, timestamp: /^\d+$/.test(item.updated) ? Number(item.updated) : Date.parse(item.updated) || 0 }))
    .sort((a, b) => b.timestamp - a.timestamp || a.index - b.index)
    .map(value => value.item);
  const openIssues = sortByUpdated(allOpenIssues).slice(0, 6);
  const mergeRequests = sortByUpdated(allMergeRequests).slice(0, 6);
  const activities = allActivities.slice(0, 8);
  const pendingNotifications = allNotifications.filter(item => item.unread).slice(0, 8);
  const recentRepositories = repositories
    .map((repo, index) => ({ repo, index, timestamp: Date.parse(repo.updated) || 0 }))
    .sort((a, b) => b.timestamp - a.timestamp || a.index - b.index)
    .slice(0, 6)
    .map(item => item.repo);

  const contributionDays = Array.from({ length: 90 }, () => 0);
  if (remote && account) {
    const cutoff = Date.now() - 90 * 24 * 60 * 60 * 1000;
    const commits = (await readAcrossRepositories(repositories, repo => readCommitLog(`${repo.owner}/${repo.name}`, repo.branch))).flat();
    for (const commit of commits) {
      if (commit.author.toLowerCase() !== account.login.toLowerCase()) continue;
      const timestamp = Number(commit.created) * 1000;
      const day = Math.floor((Date.now() - timestamp) / (24 * 60 * 60 * 1000));
      if (timestamp >= cutoff && day >= 0 && day < contributionDays.length) contributionDays[contributionDays.length - 1 - day]++;
    }
  }

  return {
    repositories,
    recentRepositories,
    pendingNotifications,
    pendingNotificationCount: allNotifications.filter(item => item.unread).length,
    openIssues,
    openIssueCount: allOpenIssues.length,
    mergeRequests,
    openMergeRequestCount: allMergeRequests.filter(item => item.state.toLowerCase() === "open" && !item.draft).length,
    activities,
    contributionDays,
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
