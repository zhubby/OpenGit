/**
 * [INPUT]: 当前会话、MR 路径与含 Markdown 正文的版本化变更。
 * [OUTPUT]: MR、快照、分段历史、检查、资格和当前操作权限。历史 MR 只读并独立分页读取审批。
 * [POS]: 固定评审详情聚合，不把 Issue 当作 MR 返回。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { positiveInt, upstreamFailure } from "@/lib/api/opengit";
import { objectBody, stringField } from "@/lib/api/validation";
import { mergeRequest, stringList, type MergeContext } from "@/lib/reviews-live/api";
import { check, decision, discussion, eligibility, historyPage, mergeItem, snapshot } from "@/lib/reviews-live/projection";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request, context: MergeContext) {
  try {
    const value = await mergeRequest(request, context); if (value instanceof Response) return value;
    const { session, client, key, item, requestId } = value;
    if (String(item.author).startsWith("external:")) {
      const [reviews, comments] = await Promise.all([
        client.listReviewPage(session.token, { ...key, after: "0", limit: "20" }, requestId),
        client.listCommentPage(session.token, { ...key, after: "0", limit: "50" }, requestId),
      ]);
      return jsonSuccess(request, {
        item: mergeItem(item), historical: {
          reviews: Array.isArray(reviews.reviews) ? reviews.reviews.map(decision) : [],
          next: String(reviews.next ?? "0"), more: reviews.more === true,
        },
        comments: Array.isArray(comments.comments) ? comments.comments.map(discussion) : [],
        commentsNext: String(comments.next ?? "0"), commentsMore: comments.more === true,
      });
    }
    const [versions, history, comments, repo, profile] = await Promise.all([client.listMergeVersions(session.token, key, requestId), client.listReviewHistory(session.token, { ...key, limit: "20", cursor: "" }, requestId), client.listCommentPage(session.token, { ...key, after: "0", limit: "50" }, requestId), client.getRepository(session.token, { repo: key.repo }, requestId), client.profile(session.token, requestId)]);
    const latest = comments.more === true ? await client.listCommentPage(session.token, { ...key, after: "0", limit: "50", latest: true }, requestId) : { comments: [] };
    const snapshots = Array.isArray(versions.versions) ? versions.versions.map(snapshot).reverse() : [];
    const current = snapshots[0];
    const status = item.state === "open" ? await client.mergeStatus(session.token, key, requestId) : { head: current?.head ?? "", base: current?.base ?? "", reasons: ["not open or draft"] };
    const checks = status.head ? await client.listChecks(session.token, { repo: key.repo, revision: status.head }, requestId) : {};
    return jsonSuccess(request, { item: mergeItem(item), snapshots, history: historyPage(history), comments: Array.isArray(comments.comments) ? comments.comments.map(discussion) : [], latestComments: Array.isArray(latest.comments) ? latest.comments.map(discussion) : [], commentsNext: String(comments.next ?? "0"), commentsMore: comments.more === true, status: eligibility(status), checks: Array.isArray(checks.checks) ? checks.checks.map(check) : [], login: String(profile.login ?? ""), role: String(repo.role ?? "0"), archived: repo.archived === true });
  } catch (error) { return upstreamFailure(request, error); }
}
export async function PATCH(request: Request, context: MergeContext) {
  try {
    const value = await mergeRequest(request, context, true); if (value instanceof Response) return value;
    if (request.headers.has("idempotency-key")) return jsonFailure(request, 400, "BAD_REQUEST", "Idempotency keys are unsupported for this operation.");
    const body = await objectBody(request, ["version", "title", "body", "state", "draft", "reviewers", "labels", "assignee", "milestone"], 73728); if (body instanceof Response) return body;
    if (typeof body.version !== "string" || !positiveInt(body.version) || (body.title !== undefined && (!stringField(body.title, 511) || !body.title.trim())) || (body.body !== undefined && !stringField(body.body, 65536)) || (body.state !== undefined && !["open", "closed"].includes(String(body.state))) || (body.draft !== undefined && typeof body.draft !== "boolean") || (body.reviewers !== undefined && !stringList(body.reviewers)) || (body.labels !== undefined && !stringList(body.labels)) || (body.assignee !== undefined && (!stringField(body.assignee, 255))) || (body.milestone !== undefined && (!stringField(body.milestone, 255))) || (body.labels !== undefined && !Array.isArray(body.labels))) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid merge request update.");
    const { client, session, key, requestId } = value;
    const item = await client.updateItem(session.token, { ...key, version: body.version, ...(body.title !== undefined ? { title: body.title } : {}), ...(body.body !== undefined ? { body: body.body } : {}), ...(body.state !== undefined ? { state: body.state } : {}), ...(body.draft !== undefined ? { draft: body.draft } : {}), ...(body.reviewers !== undefined ? { reviewers: { values: body.reviewers } } : {}), ...(body.labels !== undefined ? { labels: { values: body.labels } } : {}), ...(body.assignee !== undefined ? { assignee: body.assignee } : {}), ...(body.milestone !== undefined ? { milestone: body.milestone } : {}) }, requestId);
    return jsonSuccess(request, { item: mergeItem(item) });
  } catch (error) { return upstreamFailure(request, error); }
}
