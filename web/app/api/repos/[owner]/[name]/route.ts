/**
 * [INPUT]: 已认证仓库路径、版本与受限基础设置。
 * [OUTPUT]: 真实仓库、偏好或按版本更新的常规设置，归档与取消归档单独提交。
 * [POS]: GetRepository/UpdateRepository 显式 BFF 边界。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, projectRepository, repoName, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { positiveInt } from "@/lib/api/opengit";
import { csrfFailure } from "@/lib/api/security";
import { branchName, objectBody, stringField } from "@/lib/api/validation";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string }> }) { const session = await requireSession(request); if (!isSession(session)) return session; const { owner, name } = await context.params; const repo = repoName(owner, name); if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path."); try { const client = requestClient(request); const id = request.headers.get("x-request-id") ?? undefined; const [repository, preference] = await Promise.all([client.getRepository(session.token, { repo }, id), client.getPreference(session.token, { repo }, id)]); return jsonSuccess(request, { repository: projectRepository(repository), preference: { star: Boolean(preference.star), watch: Boolean(preference.watch), mute: Boolean(preference.mute) } }); } catch (error) { return upstreamFailure(request, error); } }

export async function PATCH(request: Request, context: { params: Promise<{ owner: string; name: string }> }) {
  const csrf = await csrfFailure(request); if (csrf) return csrf;
  if (new URL(request.url).search || request.headers.has("idempotency-key")) return jsonFailure(request, 400, "BAD_REQUEST", "Unsupported update options.");
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name } = await context.params;
  const repo = repoName(owner, name); if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path.");
  const body = await objectBody(request, ["version", "description", "branch", "public", "archived"]);
  if (body instanceof Response) return body;
  if (typeof body.version !== "string" || !positiveInt(body.version)
    || (body.description !== undefined && !stringField(body.description))
    || (body.branch !== undefined && !branchName(body.branch)) || (body.public !== undefined && typeof body.public !== "boolean")
    || (body.archived !== undefined && (typeof body.archived !== "boolean" || Object.keys(body).length !== 2))
    || Object.keys(body).length < 2) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository update.");
  try {
    const repository = await requestClient(request).updateRepository(session.token, { repo, ...body }, request.headers.get("x-request-id") ?? undefined);
    return jsonSuccess(request, { repository: projectRepository(repository) });
  } catch (error) { return upstreamFailure(request, error); }
}
