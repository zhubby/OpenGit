/**
 * [INPUT]: 仓库转移目标 owner 或受让方确认。
 * [OUTPUT]: 转移后的仓库摘要。
 * [POS]: TransferRepository 双阶段 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, projectRepository, repoName, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody } from "@/lib/api/security";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function POST(request: Request, context: { params: Promise<{ owner: string; name: string }> }) { const csrf = await csrfFailure(request); if (csrf) return csrf; const session = await requireSession(request); if (!isSession(session)) return session; const { owner, name } = await context.params; const repo = repoName(owner, name); if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path."); let value: unknown; try { value = await readJsonBody(request, 8192); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Invalid transfer body."); } const body = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; if (Object.keys(body).some(key => !["owner", "accept"].includes(key)) || typeof body.owner !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(body.owner) || (body.accept !== undefined && typeof body.accept !== "boolean")) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid transfer body."); try { const result = await requestClient(request).transferRepository(session.token, { repo, owner: body.owner, accept: body.accept === true }, request.headers.get("x-request-id") ?? undefined); return jsonSuccess(request, { repository: projectRepository(result) }); } catch (error) { return upstreamFailure(request, error); } }
