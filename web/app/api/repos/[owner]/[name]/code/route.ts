/**
 * [INPUT]: 本人会话、仓库路径和允许的代码读取参数。
 * [OUTPUT]: 鉴权后的代码、日志、提交元数据或父提交补丁，字节以 Base64 传递。
 * [POS]: ReadCode 的只读 BFF，拒绝重复参数与无效的提交 SHA。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, repoName, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { isCommitOid } from "@/lib/commit-links";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const allowed = new Set(["action", "revision", "path", "base", "limit", "query", "skip"]);
const actions = new Set(["refs", "log", "tree", "file", "diff", "commit", "commit-diff"]);

export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string }> }) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const { owner, name } = await context.params;
  const repo = repoName(owner, name);
  if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path.");

  const params = new URL(request.url).searchParams;
  for (const key of params.keys()) {
    if (!allowed.has(key) || params.getAll(key).length !== 1) {
      return jsonFailure(request, 400, "BAD_REQUEST", "Invalid query parameter.");
    }
  }
  const action = params.get("action") ?? "file";
  const revision = params.get("revision") ?? "";
  const base = params.get("base") ?? "";
  if (!actions.has(action)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid code action.");
  if (action === "commit" || action === "commit-diff") {
    const fields = action === "commit" ? ["action", "revision"] : ["action", "revision", "base", "path"];
    if (!isCommitOid(revision) || (params.has("base") && !isCommitOid(base))
      || Array.from(params.keys()).some(key => !fields.includes(key))) {
      return jsonFailure(request, 400, "BAD_REQUEST", "Invalid commit query.");
    }
  }
  try {
    const result = await requestClient(request).readCode(session.token, {
      repo, action, revision, base, path: params.get("path") ?? "", limit: params.get("limit") ?? "0",
      query: params.get("query") ?? "", skip: params.get("skip") ?? "0",
    }, request.headers.get("x-request-id") ?? undefined);
    const dataBase64 = result.data instanceof Uint8Array ? Buffer.from(result.data).toString("base64")
      : typeof result.data === "string" ? Buffer.from(result.data, "base64").toString("base64") : "";
    return jsonSuccess(request, { dataBase64, truncated: Boolean(result.truncated), oid: String(result.oid ?? "") });
  } catch (error) {
    return upstreamFailure(request, error);
  }
}
