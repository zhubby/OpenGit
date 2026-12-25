/**
 * [INPUT]: 已认证会话或 fixture 模式下的统一资源保存查询定义。
 * [OUTPUT]: 统一资源保存查询列表或版本化保存结果，旧版代码查询单独管理。
 * [POS]: 保存查询的显式 BFF 边界。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
import { webDataMode } from "@/lib/opengit/data-source";
import { listFixtureSavedSearches, putFixtureSavedSearch } from "@/lib/search/saved-fixtures";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const KINDS = new Set(["repository", "code", "issue", "merge_request", "mr", "release", "wiki", "snippet", "organization", "user"]);
function validName(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value); }
function validText(value: unknown, max: number): value is string { return typeof value === "string" && value.length > 0 && Buffer.byteLength(value, "utf8") <= max && !/[\u0000-\u001f\u007f]/.test(value); }
function project(value: Record<string, unknown>) {
  const resources = (value.resources && typeof value.resources === "object" ? value.resources : {}) as Record<string, unknown>;
  return {
    name: String(value.name ?? ""),
    version: String(value.version ?? "0"),
    updated: String(value.updated ?? "0"),
    resources: {
      query: String(resources.query ?? ""),
      kinds: Array.isArray(resources.kinds) ? resources.kinds.map(String) : [],
      repos: Array.isArray(resources.repos) ? resources.repos.map(String) : [],
      revision: String(resources.revision ?? ""),
      path: String(resources.path ?? ""),
    },
  };
}

function parseInput(body: unknown): { name: string; version: string; resources: { query: string; kinds: string[]; repos: string[]; revision: string; path: string } } | null {
  if (!body || typeof body !== "object") return null;
  const value = body as Record<string, unknown>;
  const resources = value.resources && typeof value.resources === "object" ? value.resources as Record<string, unknown> : value;
  const kinds = Array.isArray(resources.kinds) ? resources.kinds.map(String).map(kind => kind === "mr" ? "merge_request" : kind) : [];
  const repos = Array.isArray(resources.repos) ? resources.repos.map(String) : [];
  if (!validName(value.name) || !validText(resources.query, 512) || kinds.some(kind => !KINDS.has(kind)) || repos.length > 200 || repos.some(repo => !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repo))) return null;
  const revision = typeof resources.revision === "string" ? resources.revision : "";
  const path = typeof resources.path === "string" ? resources.path : "";
  if (revision.length > 4096 || path.length > 4096 || !/^[^\u0000-\u001f\u007f]*$/.test(revision) || !/^[^\u0000-\u001f\u007f]*$/.test(path)) return null;
  return { name: value.name, version: typeof value.version === "string" && /^\d+$/.test(value.version) ? value.version : "0", resources: { query: resources.query, kinds, repos, revision, path } };
}

export async function GET(request: Request) {
  if (webDataMode() === "fixtures") return jsonSuccess(request, { searches: listFixtureSavedSearches() });
  const session = await requireSession(request); if (!isSession(session)) return session;
  try {
    const response = await requestClient(request).listSavedSearches(session.token, { after: "", limit: "200" }, request.headers.get("x-request-id") ?? undefined);
    return jsonSuccess(request, { searches: Array.isArray(response.searches) ? response.searches.filter(value => value?.resources).map(value => project(value)) : [] });
  } catch (error) { return upstreamFailure(request, error); }
}

export async function POST(request: Request) {
  const security = await csrfFailure(request); if (security) return security;
  let body: unknown;
  try { body = await readJsonBody(request, 16 * 1024); } catch (error) { return jsonFailure(request, error instanceof RequestBodyTooLargeError ? 413 : 400, "BAD_REQUEST", "A valid bounded JSON body is required."); }
  const input = parseInput(body); if (!input) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid saved search definition.");
  if (webDataMode() === "fixtures") {
    try { return jsonSuccess(request, { search: putFixtureSavedSearch({ name: input.name, version: input.version, resources: input.resources }) }, input.version === "0" ? 201 : 200); }
    catch (error) { if (error instanceof Error && error.message === "VERSION_CONFLICT") return jsonFailure(request, 409, "CONFLICT", "The saved search was changed elsewhere.", true); return jsonFailure(request, 400, "BAD_REQUEST", "Invalid saved search version."); }
  }
  const session = await requireSession(request); if (!isSession(session)) return session;
  try {
    const response = await requestClient(request).saveSearch(session.token, { name: input.name, version: input.version, resources: input.resources }, request.headers.get("x-request-id") ?? undefined);
    return jsonSuccess(request, { search: project(response as Record<string, unknown>) }, input.version === "0" ? 201 : 200);
  } catch (error) { return upstreamFailure(request, error); }
}
