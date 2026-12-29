/**
 * [INPUT]: 当前会话、稳定仓库 ID 和可选工作项编号。
 * [OUTPUT]: 当前可见的仓库所有者、仓库名以及指定工作项的类型，不返回正文。
 * [POS]: 收件箱和主页共用的来源解析接口，按原仓库 ID 校验工作项权限。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, projectRepository, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { isWorkItemNumber } from "@/lib/work-item-number";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { id } = await context.params;
  const params = new URL(request.url).searchParams;
  const number = params.get("number");
  if (!/^[0-9a-f]{32}$/.test(id) || params.size !== (number === null ? 0 : 1) ||
      (number !== null && !isWorkItemNumber(number))) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid notification source.");
  }
  try {
    const client = requestClient(request);
    const requestId = request.headers.get("x-request-id") ?? undefined;
    const { owner, name } = projectRepository(await client.getRepository(session.token, { repo: id }, requestId));
    if (number === null) return jsonSuccess(request, { owner, name });
    const { kind } = await client.getItem(session.token, { repo: id, number }, requestId);
    if (kind !== "issue" && kind !== "mr") return jsonFailure(request, 404, "NOT_FOUND", "Unknown work item.");
    return jsonSuccess(request, { owner, name, kind });
  } catch (error) { return upstreamFailure(request, error); }
}
