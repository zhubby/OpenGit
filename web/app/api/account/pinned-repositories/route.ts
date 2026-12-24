/**
 * [INPUT]: 本人会话、同源 CSRF 请求和有序仓库 ID 列表。
 * [OUTPUT]: 当前账号置顶仓库列表和版本号。
 * [POS]: P2-1 置顶仓库 BFF，服务端执行可见性检查。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { requireSession, isSession, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { openGitClient } from "@/lib/opengit/grpc";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
function int64(value: unknown): string | null { const text = String(value ?? ""); try { return /^(?:0|[1-9]\d*)$/.test(text) && BigInt(text) <= BigInt("9223372036854775807") ? text : null; } catch { return null; } }
function project(value: Record<string, unknown>) { const version = int64(value.version); if (!version) throw new Error("Invalid pinned repository version."); return { repositories: Array.isArray(value.repositories) ? value.repositories.map(String) : [], version }; }
export async function GET(request: Request) { const session = await requireSession(request); if (!isSession(session)) return session; try { return jsonSuccess(request, project(await openGitClient().getPinnedRepositories(session.token))); } catch (error) { return upstreamFailure(request, error); } }
export async function PUT(request: Request) {
  const session = await requireSession(request); if (!isSession(session)) return session;
  const security = await csrfFailure(request); if (security) return security;
  let body: unknown;
  try { body = await readJsonBody(request, 4096); } catch (error) { return jsonFailure(request, error instanceof RequestBodyTooLargeError ? 413 : 400, "BAD_REQUEST", "A valid bounded JSON body is required."); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return jsonFailure(request, 400, "BAD_REQUEST", "Pinned repositories are invalid.");
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some(key => !["repositories", "version"].includes(key)) || !Array.isArray(input.repositories) || typeof input.version !== "string" || !int64(input.version)) return jsonFailure(request, 400, "BAD_REQUEST", "Pinned repositories are invalid.");
  const repositories = input.repositories as unknown[];
  if (repositories.length > 6 || repositories.some((item) => typeof item !== "string" || item.length > 160)) return jsonFailure(request, 400, "BAD_REQUEST", "At most six valid repositories may be pinned.");
  try { return jsonSuccess(request, project(await openGitClient().updatePinnedRepositories(session.token, { repositories, version: input.version }))); }
  catch (error) { return upstreamFailure(request, error); }
}
