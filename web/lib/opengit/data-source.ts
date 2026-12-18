/**
 * [INPUT]: Web 数据源环境变量、当前会话 Cookie 和 BFF JSON 响应。
 * [OUTPUT]: 可在 fixtures 与同源 BFF 之间切换的服务端查询边界。
 * [POS]: Server Component 与未来真实 OpenGit 数据接入的唯一入口，不在浏览器暴露上游配置。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { cookies } from "next/headers";
import { repos as fixtureRepos, type Event, type Issue, type Repo } from "@/lib/fixtures";
import type { Notification } from "@/lib/fixtures";

export type WebDataMode = "fixtures" | "remote";

export type RemoteRepository = {
  id: string;
  owner: string;
  name: string;
  description?: string;
  branch?: string;
  role?: string;
  archived?: boolean;
  internal?: boolean;
  topics?: string[];
};

export type RemoteRepositoryPage = { repositories: RemoteRepository[] };

export class WebDataSourceError extends Error {
  constructor(message: string, readonly status = 503) {
    super(message);
    this.name = "WebDataSourceError";
  }
}

/**
 * The default remains local fixtures so the design prototype stays usable
 * without an OpenGit process. Set OPENGIT_WEB_DATA_SOURCE=remote only after
 * the BFF routes and a session are available.
 */
export function webDataMode(): WebDataMode {
  return process.env.OPENGIT_WEB_DATA_SOURCE === "remote" ? "remote" : "fixtures";
}

function apiOrigin(): URL {
  const raw = process.env.OPENGIT_WEB_API_ORIGIN?.trim();
  if (!raw) throw new WebDataSourceError("OPENGIT_WEB_API_ORIGIN is required for remote Web data.");
  let origin: URL;
  try {
    origin = new URL(raw);
  } catch {
    throw new WebDataSourceError("OPENGIT_WEB_API_ORIGIN must be an absolute URL.", 400);
  }
  if (origin.protocol !== "http:" && origin.protocol !== "https:") {
    throw new WebDataSourceError("OPENGIT_WEB_API_ORIGIN must use HTTP or HTTPS.", 400);
  }
  if (origin.username || origin.password) {
    throw new WebDataSourceError("OPENGIT_WEB_API_ORIGIN must not contain credentials.", 400);
  }
  return origin;
}

async function bffJson<T>(path: string): Promise<T> {
  const url = new URL(path, apiOrigin());
  const store = await cookies();
  const requestHeaders = new Headers({ accept: "application/json" });
  const sessionName = process.env.NODE_ENV === "production" ? "__Host-opengit_session" : "opengit_session";
  const csrfName = process.env.NODE_ENV === "production" ? "__Host-opengit_csrf" : "opengit_csrf";
  const session = store.get(sessionName)?.value;
  const csrf = store.get(csrfName)?.value;
  if (session) requestHeaders.set("cookie", `${sessionName}=${encodeURIComponent(session)}${csrf ? `; ${csrfName}=${encodeURIComponent(csrf)}` : ""}`);
  const response = await fetch(url, { headers: requestHeaders, cache: "no-store" });
  if (!response.ok) {
    throw new WebDataSourceError(`BFF request failed with HTTP ${response.status}.`, response.status);
  }
  const payload: unknown = await response.json();
  if (!payload || typeof payload !== "object" || !("data" in payload)) {
    throw new WebDataSourceError("BFF returned an invalid JSON envelope.", 502);
  }
  return (payload as { data: T }).data;
}

function mapRepository(repository: RemoteRepository): Repo {
  return {
    owner: repository.owner,
    name: repository.name,
    description: repository.description ?? "",
    branch: repository.branch ?? "main",
    stars: 0,
    updated: "recently",
    language: "Unknown",
    visibility: repository.internal ? "INTERNAL" : "PRIVATE",
  };
}

export async function readRepositories(): Promise<Repo[]> {
  if (webDataMode() === "fixtures") return fixtureRepos;
  const page = await bffJson<RemoteRepositoryPage>("/api/repos");
  return page.repositories.map(mapRepository);
}

export async function readRepository(owner: string, name: string): Promise<Repo | undefined> {
  const repositories = await readRepositories();
  return repositories.find((repository) => repository.owner === owner && repository.name === name);
}

/**
 * These helpers deliberately preserve the fixture shape. They are the
 * migration seam for the remaining P0 resources once their BFF handlers are
 * available, while keeping the prototype's current client components stable.
 */
export async function readIssues(repo: string): Promise<Issue[]> {
  if (webDataMode() === "fixtures") {
    const { issuesForRepo } = await import("@/lib/issues");
    return issuesForRepo(repo);
  }
  const page = await bffJson<{ items: Issue[] }>(`/api/repos/${encodeURIComponent(repo.split("/")[0])}/${encodeURIComponent(repo.split("/")[1])}/issues`);
  return page.items;
}

export async function readNotifications(): Promise<Notification[]> {
  if (webDataMode() === "fixtures") return (await import("@/lib/fixtures")).notifications;
  const page = await bffJson<{ notifications: Notification[] }>("/api/notifications");
  return page.notifications;
}

export async function readEvents(repo?: string): Promise<Event[]> {
  if (webDataMode() === "fixtures") return (await import("@/lib/fixtures")).events.filter((event) => !repo || event.repo === repo);
  if (!repo) return [];
  const [owner, name] = repo.split("/");
  const page = await bffJson<{ events: Event[] }>(`/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/events/history`);
  return page.events;
}
