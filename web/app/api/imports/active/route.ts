/**
 * [INPUT]: 本人完整 Web 会话。
 * [OUTPUT]: 顶栏所需的进行中任务标识、目标和阶段。
 * [POS]: 只读导入进度，不返回来源、凭证或预检快照。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonSuccess } from "@/lib/api/errors";
import { upstreamFailure } from "@/lib/api/opengit";
import { actor } from "@/lib/imports/access";
import { activeImports } from "@/lib/imports/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const access = await actor(request);
    if (access instanceof Response) return access;
    return jsonSuccess(request, { jobs: activeImports(access.user) });
  } catch (error) { return upstreamFailure(request, error); }
}
