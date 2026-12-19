/**
 * [INPUT]: 实例管理员会话和真实 OpenGit 统计及监控。
 * [OUTPUT]: 无缓存、脱敏的健康快照，认证或上游失败明确返回。
 * [POS]: Admin 健康只读 BFF，禁止通过浏览器指定身份或 RPC。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, upstreamFailure } from "@/lib/api/opengit";
import { requireAdministrator } from "@/lib/admin/api";
import { loadAdminHealth } from "@/lib/admin/data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await requireAdministrator(request);
  if (!isSession(session)) return session;
  if ([...new URL(request.url).searchParams].length) return jsonFailure(request, 400, "BAD_REQUEST", "Health does not accept query parameters.");
  try { return jsonSuccess(request, await loadAdminHealth(session.token, request.headers.get("x-request-id") ?? undefined)); }
  catch (error) { return upstreamFailure(request, error); }
}
