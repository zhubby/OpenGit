/**
 * [INPUT]: MR 编号及属于该 MR 的快照版本。
 * [OUTPUT]: 固定快照相对共同祖先的 UTF-8 diff 和截断标记。
 * [POS]: 只允许从 ListMergeVersions 选择提交，禁止客户端注入任意对象。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { positiveInt, upstreamFailure } from "@/lib/api/opengit";
import { mergeRequest, queryFields, type MergeContext } from "@/lib/reviews-live/api";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request, context: MergeContext) {
  try {
    const value = await mergeRequest(request, context); if (value instanceof Response) return value;
    const query = queryFields(request, ["version"]); const version = positiveInt(query?.get("version") ?? null);
    if (!query || !version) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid snapshot version.");
    const versions = await value.client.listMergeVersions(value.session.token, value.key, value.requestId);
    const selected = Array.isArray(versions.versions) ? versions.versions.find(item => String(item.version) === version) : undefined;
    if (!selected) return jsonFailure(request, 404, "NOT_FOUND", "Snapshot not found.");
    const code = await value.client.readCode(value.session.token, { repo: value.key.repo, action: "diff", revision: selected.head, base: selected.ancestor }, value.requestId);
    return jsonSuccess(request, { diff: Buffer.from(code.data as Uint8Array).toString("utf8"), truncated: code.truncated === true, version });
  } catch (error) { return upstreamFailure(request, error); }
}
