/**
 * [INPUT]: 当前身份、仓库、限定方法与原创建请求的幂等键。
 * [OUTPUT]: 已确认的 Issue 编号、评论编号或 Release 标签，不透传回执正文和指纹。
 * [POS]: 只读查询 GetOperationReceipt，原授权、方法、资源身份与返回类型全部核对后才能确认。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess, requestId } from "@/lib/api/errors";
import { isSession, repoName, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { decodeCreatedResource } from "@/lib/opengit/grpc";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const messages = {
  create_issue: "opengit.v1.Item",
  comment: "opengit.v1.Discussion",
  create_release: "opengit.v1.Release",
} as const;

export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string }> }) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const { owner, name } = await context.params;
  const repo = repoName(owner, name);
  const key = request.headers.get("idempotency-key");
  const method = request.headers.get("x-operation-method");
  if (!repo || !key || !/^[\x21-\x7e]{1,128}$/.test(key) || !method || !Object.hasOwn(messages, method) || new URL(request.url).search) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid receipt request.");
  }
  try {
    const client = requestClient(request);
    const id = requestId(request);
    const repository = await client.getRepository(session.token, { repo }, id);
    const receipt = await client.getOperationReceipt(session.token, { method, key }, id);
    const type = messages[method as keyof typeof messages];
    if (!repository.id || receipt.repo !== repository.id || receipt.key !== key || receipt.method !== method ||
        receipt.state !== "committed" || receipt.resultType !== type || !Buffer.isBuffer(receipt.result)) {
      return jsonFailure(request, 404, "NOT_FOUND", "No matching receipt.");
    }
    const resource = decodeCreatedResource(type, receipt.result);
    if (resource.repo !== repository.id) return jsonFailure(request, 404, "NOT_FOUND", "No matching receipt.");
    if (method === "create_issue" && resource.kind === "issue") return jsonSuccess(request, { number: resource.number });
    if (method === "comment" && resource.number !== "0") return jsonSuccess(request, { number: resource.number, id: resource.id });
    if (method === "create_release") return jsonSuccess(request, { tag: resource.tag });
    return jsonFailure(request, 404, "NOT_FOUND", "No matching receipt.");
  } catch (error) { return upstreamFailure(request, error); }
}
