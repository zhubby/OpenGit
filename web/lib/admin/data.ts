/**
 * [INPUT]: 当前管理员令牌、真实 Stats/GetMonitoring/Audit 响应和有界分页。
 * [OUTPUT]: 保留 int64 精度的健康与审计投影，无上游详情及演示回退。
 * [POS]: Admin 的显式只读 RPC 适配器，上游每次继续执行实例管理员鉴权。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { projectEvent, type RpcValue } from "@/lib/api/opengit";
import { openGitClient } from "@/lib/opengit/grpc";
import type { AdminAuditPage, AdminHealth, AdminOrganizationPage, AdminOrganizationSummary, AdminProjectPage, AdminProjectSummary } from "./types";

function uint(value: unknown): string {
  const text = String(value ?? "0");
  if (!/^(?:0|[1-9]\d*)$/.test(text) || text.length > 20 || BigInt(text) > BigInt("18446744073709551615")) throw new Error("Invalid OpenGit counter.");
  return text;
}

export function projectAdminHealth(stats: RpcValue, monitoring: RpcValue): AdminHealth {
  const sampledNano = uint(monitoring.sampledUnixNano);
  const expectedVersion = process.env.OPENGIT_COMPATIBLE_VERSION?.trim();
  const version = String(stats.version ?? "");
  return {
    version, ready: stats.ready === true, database: String(stats.database ?? ""), schemaVersion: uint(stats.schemaVersion),
    users: uint(stats.users), repositories: uint(stats.repositories), events: uint(stats.events), storedBytes: uint(stats.bytes),
    freeBytes: uint(monitoring.freeBytes), requests: uint(monitoring.requests), errors: uint(monitoring.errors),
    activeStreams: uint(monitoring.activeStreams), uptimeSeconds: uint(monitoring.uptimeSeconds), p95LatencyMicros: uint(monitoring.p95LatencyMicros),
    sampledAt: sampledNano === "0" ? null : new Date(Number(BigInt(sampledNano) / BigInt(1000000))).toISOString(),
    compatible: expectedVersion ? version === expectedVersion : null,
  };
}

export async function loadAdminHealth(token: string, requestId?: string): Promise<AdminHealth> {
  const client = openGitClient();
  const [stats, monitoring] = await Promise.all([client.stats(token, requestId), client.getMonitoring(token, requestId)]);
  return projectAdminHealth(stats, monitoring);
}

export async function loadAdminAudit(token: string, after: string, limit: number, requestId?: string): Promise<AdminAuditPage> {
  const result = await openGitClient().audit(token, { after, limit: limit + 1 }, requestId);
  if (!Array.isArray(result.events) || result.events.length > limit + 1 || typeof result.epoch !== "string") throw new Error("Invalid OpenGit audit page.");
  let previous = BigInt(after);
  const projected = result.events.map((value: RpcValue) => {
    const event = projectEvent(value);
    if (BigInt(event.id) <= previous) throw new Error("Invalid OpenGit audit ordering.");
    previous = BigInt(event.id);
    return event;
  });
  const events = projected.slice(0, limit);
  return { events, nextCursor: projected.length > limit ? events.at(-1)!.id : null, epoch: result.epoch };
}

const text = (value: unknown) => String(value ?? "");
const count = (value: unknown) => {
  const result = text(value || "0");
  if (!/^(?:0|[1-9]\d*)$/.test(result) || result.length > 19 || BigInt(result) > BigInt("9223372036854775807")) throw new Error("Invalid Admin count.");
  return result;
};
const field = (row: RpcValue, key: string) => row[key] ?? row[key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`)];

export function projectAdminOrganization(value: RpcValue): AdminOrganizationSummary {
  const organization = (field(value, "organization") ?? {}) as RpcValue;
  return {
    name: text(field(organization, "name")), description: text(field(organization, "description")), avatarSeed: text(field(organization, "avatarSeed")),
    owner: text(field(value, "owner")), members: count(field(value, "members")), repositories: count(field(value, "repositories")), projects: count(field(value, "projects")),
  };
}

export function projectAdminProject(value: RpcValue): AdminProjectSummary {
  return { id: text(field(value, "id")), owner: text(field(value, "owner")), name: text(field(value, "name")), description: text(field(value, "description")), closed: Boolean(field(value, "closed")), version: count(field(value, "version")), updated: count(field(value, "updated")), cursor: count(field(value, "cursor")) };
}

export async function loadAdminOrganizations(token: string, input: { query?: string; after?: string; limit?: number }, requestId?: string): Promise<AdminOrganizationPage> {
  const result = await openGitClient().adminListOrganizations(token, { query: input.query ?? "", after: input.after ?? "", limit: input.limit ?? 30 }, requestId);
  const rows = Array.isArray(result.organizations) ? result.organizations : [];
  if (rows.length > 201) throw new Error("Invalid Admin organization page.");
  const organizations = rows.map(value => projectAdminOrganization(value as RpcValue));
  const next = text(field(result, "nextAfter"));
  return { organizations, nextAfter: next || null };
}

export async function loadAdminOrganization(token: string, org: string, requestId?: string): Promise<AdminOrganizationSummary> {
  return projectAdminOrganization(await openGitClient().adminGetOrganization(token, { name: org }, requestId) as RpcValue);
}

export async function loadAdminProjects(token: string, input: { owner?: string; query?: string; after?: string; limit?: number; includeClosed?: boolean }, requestId?: string): Promise<AdminProjectPage> {
  const result = await openGitClient().adminListProjects(token, { owner: input.owner ?? "", query: input.query ?? "", after: input.after ?? "0", limit: input.limit ?? 30, includeClosed: input.includeClosed ?? false }, requestId);
  const rows = Array.isArray(result.projects) ? result.projects : [];
  if (rows.length > 201) throw new Error("Invalid Admin project page.");
  const projects = rows.map(value => projectAdminProject(value as RpcValue));
  const next = count(field(result, "nextAfter"));
  return { projects, nextAfter: next === "0" ? null : next };
}
