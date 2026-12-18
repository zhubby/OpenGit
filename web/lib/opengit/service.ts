/**
 * [INPUT]: BFF 传入的已校验请求参数和当前会话 Bearer token。
 * [OUTPUT]: OpenGit protobuf 投影后的 P0 只读资源。
 * [POS]: Route Handler 与 OpenGitClient 之间的显式 endpoint allowlist。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import {
  projectCode,
  projectEvent,
  projectIssue,
  projectNotice,
  projectPreference,
  projectRepository,
  projectUser,
  type OpenGitCode,
  type OpenGitEvent,
  type OpenGitIssue,
  type OpenGitNotice,
  type OpenGitPreference,
  type OpenGitRepository,
  type OpenGitUser,
} from "./contracts";
import { openGitClient } from "./grpc";

export type OpenGitServiceContext = { token?: string };

function repoName(owner: string, name: string): string {
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(owner) || !/^[A-Za-z0-9._-]{1,128}$/.test(name)) {
    throw new Error("Invalid repository path.");
  }
  return `${owner}/${name}`;
}

function int64(value: string): string {
  if (!/^[1-9][0-9]*$/.test(value)) throw new Error("Invalid item number.");
  const parsed = BigInt(value);
  if (parsed > BigInt("9223372036854775807")) throw new Error("Invalid item number.");
  return value;
}

function configAndClient() {
  return openGitClient();
}

function list<T>(value: unknown, key: string, project: (item: unknown) => T): T[] {
  if (!value || typeof value !== "object") return [];
  const items = (value as Record<string, unknown>)[key];
  return Array.isArray(items) ? items.map(project) : [];
}

export async function profile(context: OpenGitServiceContext): Promise<OpenGitUser> {
  return projectUser(await configAndClient().profile(context.token ?? ""));
}

export async function listRepositories(context: OpenGitServiceContext, after = "0", limit = "50", query = ""): Promise<{ repositories: OpenGitRepository[]; nextAfter?: string }> {
  const response = await configAndClient().listRepositories(context.token ?? "", { after, limit, query, deleted: false });
  const repositories = list(response, "repositories", projectRepository);
  const nextAfter = repositories.length ? repositories[repositories.length - 1].cursor : undefined;
  return { repositories, ...(nextAfter ? { nextAfter } : {}) };
}

export async function getRepository(owner: string, name: string, context: OpenGitServiceContext): Promise<OpenGitRepository> {
  const response = await configAndClient().getRepository(context.token ?? "", { repo: repoName(owner, name) });
  return projectRepository(response);
}

export async function getPreference(owner: string, name: string, context: OpenGitServiceContext): Promise<OpenGitPreference> {
  const response = await configAndClient().getPreference(context.token ?? "", { repo: repoName(owner, name) });
  return projectPreference(response);
}

export async function setPreference(owner: string, name: string, input: Pick<OpenGitPreference, "star" | "watch" | "mute">, context: OpenGitServiceContext): Promise<OpenGitPreference> {
  const response = await configAndClient().setPreference(context.token ?? "", { repo: repoName(owner, name), ...input });
  return projectPreference(response);
}

export async function readCode(owner: string, name: string, input: { action: string; revision?: string; path?: string; base?: string; limit?: string; query?: string; skip?: string }, context: OpenGitServiceContext): Promise<OpenGitCode> {
  const actions = new Set(["refs", "log", "tree", "file", "diff"]);
  if (!actions.has(input.action)) throw new Error("Invalid code action.");
  const response = await configAndClient().readCode(context.token ?? "", { repo: repoName(owner, name), ...input });
  return projectCode(response);
}

export async function listIssues(owner: string, name: string, input: { state?: string; author?: string; assignee?: string; label?: string; milestone?: string; query?: string; after?: string; limit?: string; kind?: "issue" | "mr" }, context: OpenGitServiceContext): Promise<{ items: OpenGitIssue[]; nextAfter?: string }> {
  const response = await configAndClient().listItems(context.token ?? "", { repo: repoName(owner, name), kind: input.kind ?? "issue", ...input });
  const items = list(response, "items", projectIssue);
  const nextAfter = items.length ? items[items.length - 1].number : undefined;
  return { items, ...(nextAfter ? { nextAfter } : {}) };
}

export async function getIssue(owner: string, name: string, number: string, context: OpenGitServiceContext): Promise<OpenGitIssue> {
  return projectIssue(await configAndClient().getItem(context.token ?? "", { repo: repoName(owner, name), number: int64(number) }));
}

export async function listComments(owner: string, name: string, number: string, context: OpenGitServiceContext): Promise<unknown[]> {
  const response = await configAndClient().listComments(context.token ?? "", { repo: repoName(owner, name), number });
  return list(response, "discussions", (item) => item);
}

export async function timeline(owner: string, name: string, number: string, context: OpenGitServiceContext): Promise<OpenGitEvent[]> {
  const response = await configAndClient().timeline(context.token ?? "", { repo: repoName(owner, name), number });
  return list(response, "events", projectEvent);
}

export async function listNotifications(context: OpenGitServiceContext, after = "0", limit = "50", unread = false): Promise<{ notifications: OpenGitNotice[]; nextAfter?: string }> {
  const response = await configAndClient().listNotifications(context.token ?? "", { after, limit, unread });
  const notifications = list(response, "notifications", projectNotice);
  const nextAfter = notifications.length ? notifications[notifications.length - 1].event.id : undefined;
  return { notifications, ...(nextAfter ? { nextAfter } : {}) };
}

export async function listEvents(owner: string, name: string, context: OpenGitServiceContext, after = "0", epoch = "", limit = "200"): Promise<{ events: OpenGitEvent[]; epoch: string; nextAfter?: string }> {
  const response = await configAndClient().listEvents(context.token ?? "", { repo: repoName(owner, name), after, epoch, limit });
  const events = list(response, "events", projectEvent);
  const value = response && typeof response === "object" ? response as Record<string, unknown> : {};
  const nextAfter = events.length ? events[events.length - 1].id : after;
  return { events, epoch: typeof value.epoch === "string" ? value.epoch : epoch, nextAfter };
}
