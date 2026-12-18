/**
 * [INPUT]: Authenticated 32-character stable repository id.
 * [OUTPUT]: Current visible owner and repository name.
 * [POS]: Notification links resolve stable ids through this fixed endpoint.
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, projectRepository, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { id } = await context.params;
  if (!/^[0-9a-f]{32}$/.test(id)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository id.");
  try {
    const repository = projectRepository(await requestClient(request).getRepository(session.token, { repo: id }, request.headers.get("x-request-id") ?? undefined));
    return jsonSuccess(request, { owner: repository.owner, name: repository.name });
  } catch (error) { return upstreamFailure(request, error); }
}
