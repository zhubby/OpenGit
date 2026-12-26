/**
 * [INPUT]: 路由请求、已验证的路径与查询及真实 gRPC 响应。
 * [OUTPUT]: 共享会话、版本与权限投影及脱敏上游错误。
 * [POS]: 显式 BFF 边界，不暴露任意 RPC 或上游明细。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import * as grpc from "@grpc/grpc-js";
import { jsonFailure, type ApiErrorCode } from "./errors";
import { currentSession, type Session } from "@/lib/auth/session";
import { OpenGitConfigError, OpenGitGrpcError, openGitClient } from "@/lib/opengit/grpc";

export type RpcValue = Record<string, unknown>;

export function pathPart(value: string): string | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value) || value.endsWith(".") || value.includes("..")) return null;
  return value.toLowerCase();
}

export function positiveInt(value: string | null, _label?: string): string | null {
  void _label;
  if (!value || !/^\d+$/.test(value) || value === "0") return null;
  try {
    const n = BigInt(value);
    if (n > BigInt("9223372036854775807")) return null;
  } catch { return null; }
  return value;
}

export function nonNegativeInt(value: string | null): string {
  if (!value || !/^\d+$/.test(value)) return "0";
  try {
    const n = BigInt(value);
    return n <= BigInt("9223372036854775807") ? value : "0";
  } catch { return "0"; }
}

/** Parse an optional unsigned int64 without silently accepting malformed input. */
export function strictNonNegativeInt(value: string | null): string | null {
  if (value === null || !/^\d+$/.test(value)) return null;
  try {
    const n = BigInt(value);
    return n <= BigInt("9223372036854775807") ? value : null;
  } catch {
    return null;
  }
}

export function repoName(owner: string, name: string): string | null {
  const validOwner = pathPart(owner);
  const validName = pathPart(name);
  return validOwner && validName ? `${validOwner}/${validName}` : null;
}

export async function requireSession(request: Request): Promise<Session | Response> {
  const session = await currentSession();
  if (!session) return jsonFailure(request, 401, "UNAUTHORIZED", "A valid session is required.");
  return session;
}

export function isSession(value: Session | Response): value is Session {
  return value instanceof Object && !(value instanceof Response) && "token" in value;
}

export function upstreamFailure(request: Request, error: unknown): Response {
  if (error instanceof OpenGitConfigError) return jsonFailure(request, 503, "CONFIG_MISSING", "OpenGit upstream is not configured.", true);
  if (error instanceof OpenGitGrpcError) {
    const map: Record<number, [number, ApiErrorCode, boolean]> = {
      [grpc.status.UNAUTHENTICATED]: [401, "UNAUTHORIZED", false],
      [grpc.status.PERMISSION_DENIED]: [403, "FORBIDDEN", false],
      [grpc.status.NOT_FOUND]: [404, "NOT_FOUND", false],
      [grpc.status.INVALID_ARGUMENT]: [400, "BAD_REQUEST", false],
      [grpc.status.ALREADY_EXISTS]: [409, "CONFLICT", false],
      [grpc.status.ABORTED]: [409, "CONFLICT", true],
      [grpc.status.FAILED_PRECONDITION]: [412, "PRECONDITION_FAILED", false],
      [grpc.status.OUT_OF_RANGE]: [409, "CONFLICT", false],
      [grpc.status.RESOURCE_EXHAUSTED]: [429, "UPSTREAM_UNAVAILABLE", true],
      [grpc.status.DEADLINE_EXCEEDED]: [504, "UPSTREAM_UNAVAILABLE", true],
      [grpc.status.UNAVAILABLE]: [503, "UPSTREAM_UNAVAILABLE", true],
    };
    const [status, code, retryable] = map[error.code] ?? [502, "UPSTREAM_UNAVAILABLE", true];
    return jsonFailure(request, status, code, "OpenGit request failed.", retryable, error.code === grpc.status.OUT_OF_RANGE);
  }
  return jsonFailure(request, 502, "UPSTREAM_UNAVAILABLE", "OpenGit request failed.", true);
}

export function requestClient(request: Request) {
  void request;
  return openGitClient();
}

export function projectRepository(repository: RpcValue) {
  return {
    id: String(repository.id ?? ""), owner: String(repository.owner ?? ""), name: String(repository.name ?? ""),
    description: String(repository.description ?? ""), branch: String(repository.branch ?? ""),
    role: String(repository.role ?? "0"), archived: Boolean(repository.archived), public: Boolean(repository.public),
    version: String(repository.version ?? "0"),
    stars: String(repository.stars ?? "0"),
    updated: String(repository.updated ?? "0"),
    language: String(repository.language ?? "Unknown"),
    lfsObjects: String(repository.lfsObjects ?? repository.lfs_objects ?? "0"),
    lfsBytes: String(repository.lfsBytes ?? repository.lfs_bytes ?? "0"),
    quota: String(repository.quota ?? "0"),
    topics: Array.isArray(repository.topics) ? repository.topics.map(String) : [],
  };
}

export function projectItem(item: RpcValue) {
  return {
    repo: String(item.repo ?? ""), number: String(item.number ?? "0"), kind: String(item.kind ?? ""),
    title: String(item.title ?? ""), body: String(item.body ?? ""), author: String(item.author ?? ""),
    state: String(item.state ?? ""), labels: Array.isArray(item.labels) ? item.labels.map(String) : [],
    assignees: Array.isArray(item.assignees) ? item.assignees.map(String) : item.assignee ? [String(item.assignee)] : [],
    assignee: String(item.assignee ?? ""), milestone: String(item.milestone ?? ""), version: String(item.version ?? "0"),
    created: String(item.created ?? "0"), updated: String(item.updated ?? "0"),
  };
}

export function projectEvent(event: RpcValue) {
  const int64 = (value: unknown, fallback = "0") => {
    const text = String(value ?? fallback);
    if (!/^(?:0|[1-9]\d*)$/.test(text) || text.length > 19 || BigInt(text) > BigInt("9223372036854775807")) {
      throw new Error("OpenGit event contains an invalid int64.");
    }
    return BigInt(text).toString(10);
  };
  return { id: int64(event.id), repo: String(event.repo ?? ""), actor: String(event.actor ?? ""), action: String(event.action ?? ""), number: int64(event.number), created: int64(event.created) };
}
