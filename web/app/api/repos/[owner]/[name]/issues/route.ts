/**
 * [INPUT]: Authenticated repository issue list query.
 * [OUTPUT]: Issue-only item projections and decimal pagination.
 * [POS]: ListItems BFF route.
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { csrfFailure, readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
import { isSession, projectItem, repoName, requireSession, requestClient, strictNonNegativeInt, upstreamFailure } from "@/lib/api/opengit";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string }> }) { const session = await requireSession(request); if (!isSession(session)) return session; const { owner, name } = await context.params; const repo = repoName(owner, name); if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path."); const url = new URL(request.url); const allowed = new Set(["state", "author", "assignee", "label", "milestone", "query", "after", "limit"]); for (const key of url.searchParams.keys()) if (!allowed.has(key)) return jsonFailure(request, 400, "BAD_REQUEST", "Unknown query parameter."); const after = url.searchParams.get("after") === null ? "0" : strictNonNegativeInt(url.searchParams.get("after")); const limit = url.searchParams.get("limit") === null ? "50" : strictNonNegativeInt(url.searchParams.get("limit")); if (after === null || limit === null || BigInt(limit) < BigInt(1) || BigInt(limit) > BigInt(200)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid pagination."); try { const result = await requestClient(request).listItems(session.token, { repo, kind: "issue", state: url.searchParams.get("state") ?? "", author: url.searchParams.get("author") ?? "", assignee: url.searchParams.get("assignee") ?? "", label: url.searchParams.get("label") ?? "", milestone: url.searchParams.get("milestone") ?? "", query: url.searchParams.get("query") ?? "", after, limit }, request.headers.get("x-request-id") ?? undefined); const items = Array.isArray(result.items) ? result.items.filter((item) => String(item.kind ?? "") === "issue").map(projectItem) : []; const nextAfter = items.length ? items[items.length - 1].number : undefined; return jsonSuccess(request, { items }, 200, nextAfter ? { nextAfter } : undefined); } catch (error) { return upstreamFailure(request, error); } }

export async function POST(request: Request, context: { params: Promise<{ owner: string; name: string }> }) {
  const csrf = await csrfFailure(request); if (csrf) return csrf;
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name } = await context.params; const repo = repoName(owner, name); if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path.");
  const key = request.headers.get("idempotency-key"); if (!key || !/^[\x20-\x7e]{1,128}$/.test(key)) return jsonFailure(request, 400, "BAD_REQUEST", "A valid idempotency key is required.");
  let body: unknown; try { body = await readJsonBody(request); } catch (error) { if (error instanceof RequestBodyTooLargeError) return jsonFailure(request, 413, "BAD_REQUEST", error.message); return jsonFailure(request, 400, "BAD_REQUEST", "The request body must be JSON."); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid issue body.");
  const value = body as Record<string, unknown>; const allowed = new Set(["title", "body", "labels", "milestone", "assignees"]);
  if (Object.keys(value).some((field) => !allowed.has(field)) || typeof value.title !== "string" || !value.title.trim() || typeof value.body !== "string" || (value.labels !== undefined && (!Array.isArray(value.labels) || value.labels.some((item) => typeof item !== "string"))) || (value.assignees !== undefined && (!Array.isArray(value.assignees) || value.assignees.some((item) => typeof item !== "string"))) || (value.milestone !== undefined && typeof value.milestone !== "string")) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid issue body.");
  try { const item = await requestClient(request).createIssue(session.token, { repo, title: value.title, body: value.body, labels: value.labels ?? [], milestone: value.milestone ?? "", assignees: value.assignees ?? [] }, request.headers.get("x-request-id") ?? undefined, key); return jsonSuccess(request, { item: projectItem(item) }, 201); } catch (error) { return upstreamFailure(request, error); }
}
