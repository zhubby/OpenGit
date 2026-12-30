/**
 * [INPUT]: 当前会话、仓库路径、MR 查询或含 Markdown 正文的创建参数。
 * [OUTPUT]: 真实 MR 游标页或普通及跨 Fork MR 创建结果。
 * [POS]: ListItems/CreateMergeRequest/CrossMerge 的固定 BFF。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, repoName, requireSession, requestClient, strictNonNegativeInt, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure } from "@/lib/api/security";
import { objectBody, stringField } from "@/lib/api/validation";
import { queryFields, stringList } from "@/lib/reviews-live/api";
import { mergeItem } from "@/lib/reviews-live/projection";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
type Context = { params: Promise<{ owner: string; name: string }> };
export async function GET(request: Request, context: Context) {
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name } = await context.params; const repo = repoName(owner, name); const query = queryFields(request, ["after", "limit", "state"]);
  if (!repo || !query) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid merge request query.");
  const after = strictNonNegativeInt(query.get("after") ?? "0"); const limit = strictNonNegativeInt(query.get("limit") ?? "50"); const state = query.get("state") ?? "";
  if (after === null || limit === null || BigInt(limit) < BigInt(1) || BigInt(limit) > BigInt(200) || !["", "open", "closed", "merged"].includes(state)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid merge request pagination.");
  try { const result = await requestClient(request).listItems(session.token, { repo, kind: "mr", after, limit, state }, request.headers.get("x-request-id") ?? undefined); const items = Array.isArray(result.items) ? result.items.filter(item => item.kind === "mr").map(mergeItem) : []; return jsonSuccess(request, { items }, 200, { nextAfter: items.at(-1)?.number ?? after }); } catch (error) { return upstreamFailure(request, error); }
}
export async function POST(request: Request, context: Context) {
  const denied = await csrfFailure(request); if (denied) return denied;
  const session = await requireSession(request); if (!isSession(session)) return session;
  if (request.headers.has("idempotency-key")) return jsonFailure(request, 400, "BAD_REQUEST", "Idempotency keys are unsupported for this operation.");
  const { owner, name } = await context.params; const repo = repoName(owner, name);
  const value = await objectBody(request, ["title", "body", "head", "base", "draft", "reviewers", "labels", "assignee", "milestone", "source"], 73728); if (value instanceof Response) return value;
  if (!repo || !stringField(value.title, 511) || !value.title.trim() || !stringField(value.body, 65536) || typeof value.head !== "string" || !value.head || value.head.length > 255 || typeof value.base !== "string" || !value.base || value.base.length > 255 || (value.draft !== undefined && typeof value.draft !== "boolean") || (value.reviewers !== undefined && !stringList(value.reviewers)) || (value.labels !== undefined && !stringList(value.labels)) || (value.assignee !== undefined && !stringField(value.assignee, 255)) || (value.milestone !== undefined && !stringField(value.milestone, 255)) || (value.source !== undefined && (typeof value.source !== "string" || value.source.split("/").length !== 2 || !repoName(...value.source.split("/") as [string, string])))) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid merge request.");
  try { const client = requestClient(request); const id = request.headers.get("x-request-id") ?? undefined; const input = { repo, title: value.title, body: value.body, head: value.head, base: value.base, draft: value.draft ?? false, reviewers: value.reviewers ?? [], labels: value.labels ?? [], assignee: value.assignee ?? "", milestone: value.milestone ?? "" }; const item = value.source ? await client.crossMerge(session.token, { source: value.source, item: input }, id) : await client.createMergeRequest(session.token, input, id); return jsonSuccess(request, { item: mergeItem(item) }, 201); } catch (error) { return upstreamFailure(request, error); }
}
