/**
 * [INPUT]: 个人或仓库片段查询、新建参数。
 * [OUTPUT]: 片段列表或新片段。
 * [POS]: Snippet 固定 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody } from "@/lib/api/security";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request) { const session = await requireSession(request); if (!isSession(session)) return session; const query = new URL(request.url).searchParams; try { const result = await requestClient(request).listSnippets(session.token, { repo: query.get("repo") ?? "", query: query.get("q") ?? "", after: query.get("after") ?? "", limit: query.get("limit") ?? "50" }); return jsonSuccess(request, { snippets: Array.isArray(result.snippets) ? result.snippets : [] }); } catch (error) { return upstreamFailure(request, error); } }
export async function POST(request: Request) { const csrf = await csrfFailure(request); if (csrf) return csrf; const session = await requireSession(request); if (!isSession(session)) return session; let value: unknown; try { value = await readJsonBody(request, 1_000_000); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Invalid snippet body."); } const body = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; if (typeof body.title !== "string" || !Array.isArray(body.files) || body.files.length > 20) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid snippet body."); try { return jsonSuccess(request, { snippet: await requestClient(request).createSnippet(session.token, { repo: typeof body.repo === "string" ? body.repo : "", title: body.title, files: body.files }, request.headers.get("x-request-id") ?? undefined) }, 201); } catch (error) { return upstreamFailure(request, error); } }
