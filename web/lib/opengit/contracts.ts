/**
 * [INPUT]: opengit.v1 protobuf 响应对象。
 * [OUTPUT]: 共用仓库、指派人、64 位计数和二进制投影，代码响应仅公开完整提交 ID 与对应的账号名。
 * [POS]: Protobuf 与浏览器 JSON 之间的显式映射，不作为第二份领域契约。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { isCommitOid } from "../commit-links";
import { pathPart } from "../resource-routes";

export type OpenGitRepository = {
  id: string;
  upstreamId: string;
  owner: string;
  name: string;
  description: string;
  branch: string;
  role: string;
  archived: boolean;
  public: boolean;
  topics: string[];
  cursor: string;
  stars: string;
  updated: string;
  language: string;
  lfsObjects: string;
  lfsBytes: string;
  quota: string;
};

export type OpenGitIssue = {
  repo: string;
  number: string;
  kind: "issue" | "mr";
  title: string;
  body: string;
  author: string;
  state: string;
  labels: string[];
  assignees: string[];
  milestone: string;
  version: string;
  created: string;
  updated: string;
};

export type OpenGitEvent = {
  id: string;
  repo: string;
  actor: string;
  action: string;
  number: string;
  created: string;
  epoch: string;
};

export type OpenGitNotice = {
  event: OpenGitEvent;
  read: boolean;
};

export type OpenGitCode = {
  dataBase64: string;
  truncated: boolean;
  oid: string;
  authorLogins?: Record<string, string>;
};

export type OpenGitSearchHit = {
  repo: string;
  path: string;
  line: string;
  snippet: string;
  oid: string;
};

export type OpenGitUser = {
  login: string;
  display: string;
  disabled: boolean;
  admin: boolean;
};

export type OpenGitPreference = {
  repo: string;
  star: boolean;
  watch: boolean;
  mute: boolean;
};

export function asString(value: unknown, fallback = ""): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  if (typeof value === "bigint") return value.toString(10);
  return fallback;
}

/** Only for non-negative protobuf counts, IDs and timestamps. */
export function projectCounter(value: unknown, type: "int64" | "uint64" = "int64"): string {
  const text = asString(value ?? "0");
  const max = type === "uint64" ? "18446744073709551615" : "9223372036854775807";
  if (text.length > max.length || (text.length === max.length && text > max) || !/^(?:0|[1-9]\d*)$/.test(text)) {
    throw new Error("Invalid OpenGit counter.");
  }
  return text;
}

export function asBoolean(value: unknown): boolean {
  return value === true;
}

export function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => asString(item)).filter(Boolean);
}

export function projectRepository(value: unknown): OpenGitRepository {
  const item = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return {
    id: asString(item.id),
    upstreamId: asString(item.upstreamId ?? item.upstream_id),
    owner: asString(item.owner),
    name: asString(item.name),
    description: asString(item.description),
    branch: asString(item.branch, "main"),
    role: projectCounter(item.role),
    archived: asBoolean(item.archived),
    public: asBoolean(item.public),
    topics: asStringList(item.topics),
    cursor: projectCounter(item.cursor),
    stars: projectCounter(item.stars),
    updated: projectCounter(item.updated),
    language: asString(item.language, "Unknown"),
    lfsObjects: projectCounter(item.lfsObjects ?? item.lfs_objects),
    lfsBytes: projectCounter(item.lfsBytes ?? item.lfs_bytes),
    quota: projectCounter(item.quota),
  };
}

export function projectIssue(value: unknown): OpenGitIssue {
  const item = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const assignees = asStringList(item.assignees);
  const legacyAssignee = asString(item.assignee);
  return {
    repo: asString(item.repo),
    number: projectCounter(item.number),
    kind: asString(item.kind) === "mr" ? "mr" : "issue",
    title: asString(item.title),
    body: asString(item.body),
    author: asString(item.author),
    state: asString(item.state),
    labels: asStringList(item.labels),
    assignees: assignees.length ? assignees : legacyAssignee ? [legacyAssignee] : [],
    milestone: asString(item.milestone),
    version: projectCounter(item.version),
    created: projectCounter(item.created),
    updated: projectCounter(item.updated),
  };
}

export function projectEvent(value: unknown): OpenGitEvent {
  const item = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return {
    id: projectCounter(item.id),
    repo: asString(item.repo),
    actor: asString(item.actor),
    action: asString(item.action),
    number: projectCounter(item.number),
    created: projectCounter(item.created),
    epoch: asString(item.epoch),
  };
}

export function projectNotice(value: unknown): OpenGitNotice {
  const item = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return { event: projectEvent(item.event), read: asBoolean(item.read) };
}

export function projectUser(value: unknown): OpenGitUser {
  const item = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return {
    login: asString(item.login),
    display: asString(item.display),
    disabled: asBoolean(item.disabled),
    admin: asBoolean(item.admin),
  };
}

export function projectPreference(value: unknown): OpenGitPreference {
  const item = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return {
    repo: asString(item.repo),
    star: asBoolean(item.star),
    watch: asBoolean(item.watch),
    mute: asBoolean(item.mute),
  };
}

export function bytesToBase64(value: unknown): string {
  if (Buffer.isBuffer(value)) return value.toString("base64");
  if (value instanceof Uint8Array) return Buffer.from(value).toString("base64");
  if (typeof value === "string") return Buffer.from(value, "base64").toString("base64");
  return "";
}

export function projectCode(value: unknown): OpenGitCode {
  const item = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const raw = item.authorLogins;
  const authorLogins: Record<string, string> = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [oid, login] of Object.entries(raw)) {
      if (isCommitOid(oid) && typeof login === "string" && pathPart(login) === login) authorLogins[oid] = login;
    }
  }
  return {
    dataBase64: bytesToBase64(item.data),
    truncated: asBoolean(item.truncated),
    oid: asString(item.oid),
    ...(Object.keys(authorLogins).length ? { authorLogins } : {}),
  };
}

export function projectSearchHit(value: unknown): OpenGitSearchHit {
  const item = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return {
    repo: asString(item.repo),
    path: asString(item.path),
    line: asString(item.line, "0"),
    snippet: asString(item.snippet),
    oid: asString(item.oid),
  };
}
