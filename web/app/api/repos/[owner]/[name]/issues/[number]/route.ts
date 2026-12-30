/**
 * [INPUT]: 已认证仓库 Issue 编号、版本化更新和独立指派操作。
 * [OUTPUT]: 脱敏 Issue、首屏评论分页、时间线完整性标记与版本化变更结果。
 * [POS]: 固定 Issue RPC 聚合边界，指派与内容更新各自原子执行。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { projectIssueCommentPage, projectIssueRelations } from "@/lib/issues/comments";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { csrfFailure, readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
import { isSession, positiveInt, projectEvent, projectItem, repoName, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string; number: string }> }) {
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name, number } = await context.params; const repo = repoName(owner, name); const itemNumber = positiveInt(number);
  if (!repo || !itemNumber || new URL(request.url).searchParams.size) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid issue path.");
  try {
    const client = requestClient(request); const id = request.headers.get("x-request-id") ?? undefined; const key = { repo, number: itemNumber };
    const item = await client.getItem(session.token, key, id);
    if (String(item.kind ?? "") !== "issue") return jsonFailure(request, 404, "NOT_FOUND", "Issue not found.");
    const [result, timeline, relations, repository] = await Promise.all([
      client.listCommentPage(session.token, { ...key, after: "0", limit: "50" }, id),
      client.timeline(session.token, key, id),
      client.listRelations(session.token, key, id),
      client.getRepository(session.token, { repo }, id),
    ]);
    const page = projectIssueCommentPage(result);
    const recent = page.more ? projectIssueCommentPage(await client.listCommentPage(session.token, { ...key, after: "0", limit: "50", latest: true }, id)).comments : [];
    const events = Array.isArray(timeline.events) ? timeline.events.map(projectEvent) : [];
    const projectedRelations = projectIssueRelations(relations, String(repository.id ?? ""), itemNumber);
    const repositoryIds = [...new Set(projectedRelations.flatMap(row => [row.repo, row.target]).filter(Boolean))];
    const repositoryPaths = new Map<string, string>();
    await Promise.all(repositoryIds.map(async id => {
      try { const peer = await client.getRepository(session.token, { repo: id }, id); repositoryPaths.set(id, `${String(peer.owner ?? "")}/${String(peer.name ?? "")}`); } catch { /* relation visibility was already filtered by the core */ }
    }));
    const readableRelations = projectedRelations.map(row => ({ ...row, repoPath: repositoryPaths.get(row.repo), targetPath: repositoryPaths.get(row.target) }));
    return jsonSuccess(request, { item: projectItem(item), comments: page.comments, recentComments: recent, commentsNext: page.next, commentsMore: page.more, timeline: events, timelineIncomplete: events.length >= 200, relations: readableRelations });
  } catch (error) { return upstreamFailure(request, error); }
}

export async function PATCH(request: Request, context: { params: Promise<{ owner: string; name: string; number: string }> }) {
  const csrf = await csrfFailure(request); if (csrf) return csrf;
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name, number } = await context.params; const repo = repoName(owner, name); const itemNumber = positiveInt(number, "number"); if (!repo || !itemNumber) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid issue path.");
  let body: unknown; try { body = await readJsonBody(request, 73728); } catch (error) { if (error instanceof RequestBodyTooLargeError) return jsonFailure(request, 413, "BAD_REQUEST", error.message); return jsonFailure(request, 400, "BAD_REQUEST", "The request body must be JSON."); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid issue update.");
  const value = body as Record<string, unknown>; const allowed = new Set(["version", "title", "body", "state", "labels", "assignee", "assignees", "milestone", "attachmentIds"]);
  if (Object.keys(value).some((field) => !allowed.has(field)) || typeof value.version !== "string" || !positiveInt(value.version) || (value.title !== undefined && typeof value.title !== "string") || (value.body !== undefined && typeof value.body !== "string") || (value.state !== undefined && value.state !== "open" && value.state !== "closed") || (value.labels !== undefined && (!Array.isArray(value.labels) || value.labels.some((item) => typeof item !== "string"))) || (value.assignee !== undefined && typeof value.assignee !== "string") || (value.assignees !== undefined && (!Array.isArray(value.assignees) || value.assignees.length > 32 || value.assignees.some((item) => typeof item !== "string"))) || (value.milestone !== undefined && typeof value.milestone !== "string")) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid issue update.");
  if (value.attachmentIds !== undefined && (!Array.isArray(value.attachmentIds) || value.attachmentIds.length > 16 || value.attachmentIds.some(item => typeof item !== "string" || !/^[a-f0-9]{32,128}$/.test(item)))) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid attachment identifiers.");
  if (value.assignees !== undefined && Object.keys(value).some(field => !["version", "assignees"].includes(field))) return jsonFailure(request, 400, "BAD_REQUEST", "Assignee updates must be submitted separately.");
  try {
    const client = requestClient(request); const requestId = request.headers.get("x-request-id") ?? undefined;
    const existing = await client.getItem(session.token, { repo, number: itemNumber }, requestId);
    if (existing.kind !== "issue") return jsonFailure(request, 404, "NOT_FOUND", "Issue not found.");
    if (value.assignees !== undefined) { const item = await client.setAssignees(session.token, { repo, number: itemNumber, version: value.version, assignees: value.assignees }, requestId); return jsonSuccess(request, { item: projectItem(item) }); }
    const item = await client.updateItem(session.token, { repo, number: itemNumber, version: value.version, ...(value.title !== undefined ? { title: value.title } : {}), ...(value.body !== undefined ? { body: value.body } : {}), ...(value.state !== undefined ? { state: value.state } : {}), ...(value.labels !== undefined ? { labels: { values: value.labels } } : {}), ...(value.assignee !== undefined ? { assignee: value.assignee } : {}), ...(value.milestone !== undefined ? { milestone: value.milestone } : {}), ...(value.attachmentIds !== undefined ? { attachmentIds: { values: value.attachmentIds } } : {}) }, request.headers.get("x-request-id") ?? undefined); return jsonSuccess(request, { item: projectItem(item) }); } catch (error) { return upstreamFailure(request, error); }
}
