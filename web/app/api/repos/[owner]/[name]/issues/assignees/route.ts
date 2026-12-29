/**
 * [INPUT]: 当前会话、仓库路径、登录名片段和上一页游标。
 * [OUTPUT]: 有权指派者可见的个人登录名及续页位置。
 * [POS]: 议题指派人下拉框的只读 BFF，由核心按实际仓库访问权筛选。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, pathPart, repoName, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string }> }) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const { owner, name } = await context.params;
  const repo = repoName(owner, name);
  const params = new URL(request.url).searchParams;
  const query = params.get("query") ?? "";
  const after = params.get("after") ?? "";
  const invalid = [...params.keys()].some(key => !["query", "after"].includes(key) || params.getAll(key).length !== 1);
  if (!repo || invalid || Buffer.byteLength(query) > 80 || /\p{Cc}/u.test(query) || (after && pathPart(after) !== after)) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid assignee query.");
  }
  try {
    const { logins, nextAfter } = await requestClient(request).listIssueAssignees(
      session.token, { repo, query, after, limit: "30" }, request.headers.get("x-request-id") ?? undefined,
    );
    if (!Array.isArray(logins) || logins.length > 30 || !logins.every(login => typeof login === "string" && pathPart(login) === login)
      || typeof nextAfter !== "string" || (nextAfter && nextAfter !== logins.at(-1))) throw new Error("Invalid assignee page.");
    return jsonSuccess(request, { logins, nextAfter });
  } catch (error) { return upstreamFailure(request, error); }
}
