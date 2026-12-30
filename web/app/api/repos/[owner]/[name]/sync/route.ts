/**
 * [INPUT]: 当前 Fork 仓库。
 * [OUTPUT]: 同步后的仓库摘要。
 * [POS]: SyncFork 固定 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, projectRepository, repoName, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure } from "@/lib/api/security";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function POST(request: Request, context: { params: Promise<{ owner: string; name: string }> }) { const csrf = await csrfFailure(request); if (csrf) return csrf; const session = await requireSession(request); if (!isSession(session)) return session; const { owner, name } = await context.params; const repo = repoName(owner, name); if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path."); try { return jsonSuccess(request, { repository: projectRepository(await requestClient(request).syncFork(session.token, { repo }, request.headers.get("x-request-id") ?? undefined)) }); } catch (error) { return upstreamFailure(request, error); } }
