/**
 * [INPUT]: Authenticated owner/name repository path.
 * [OUTPUT]: Repository and preference projections.
 * [POS]: Repository detail BFF route.
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, projectRepository, repoName, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string }> }) { const session = await requireSession(request); if (!isSession(session)) return session; const { owner, name } = await context.params; const repo = repoName(owner, name); if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path."); try { const client = requestClient(request); const id = request.headers.get("x-request-id") ?? undefined; const [repository, preference] = await Promise.all([client.getRepository(session.token, { repo }, id), client.getPreference(session.token, { repo }, id)]); return jsonSuccess(request, { repository: projectRepository(repository), preference: { star: Boolean(preference.star), watch: Boolean(preference.watch), mute: Boolean(preference.mute) } }); } catch (error) { return upstreamFailure(request, error); } }
