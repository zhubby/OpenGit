/**
 * [INPUT]: 当前仓库和目标 owner/name。
 * [OUTPUT]: 新 Fork 仓库摘要。
 * [POS]: ForkRepository 固定 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, repoName, requireSession, requestClient, upstreamFailure, projectRepository } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody } from "@/lib/api/security";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function POST(request: Request, context: { params: Promise<{ owner: string; name: string }> }) { const csrf = await csrfFailure(request); if (csrf) return csrf; const session = await requireSession(request); if (!isSession(session)) return session; const { owner, name } = await context.params; const repo = repoName(owner, name); if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path."); let body: unknown; try { body = await readJsonBody(request, 8192); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Invalid fork body."); } const row = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {}; if (Object.keys(row).some(key => !["owner", "name", "template"].includes(key)) || typeof row.owner !== "string" || typeof row.name !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(row.owner) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(row.name) || (row.template !== undefined && typeof row.template !== "boolean")) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid fork body."); try { const result = await requestClient(request).forkRepository(session.token, { repo, owner: row.owner, name: row.name, template: row.template === true }, request.headers.get("x-request-id") ?? undefined); return jsonSuccess(request, { repository: projectRepository(result) }, 201); } catch (error) { return upstreamFailure(request, error); } }
