/**
 * [INPUT]: 保存查询名称和删除请求。
 * [OUTPUT]: 单个保存查询或删除确认。
 * [POS]: 保存查询的单项 BFF 边界。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure } from "@/lib/api/security";
import { webDataMode } from "@/lib/opengit/data-source";
import { deleteFixtureSavedSearch, getFixtureSavedSearch } from "@/lib/search/saved-fixtures";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function namePart(value: string): string | null { return /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value) ? value : null; }
export async function GET(request: Request, context: { params: Promise<{ name: string }> }) {
  const name = namePart((await context.params).name); if (!name) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid saved search name.");
  if (webDataMode() === "fixtures") { const search = getFixtureSavedSearch(name); return search ? jsonSuccess(request, { search }) : jsonFailure(request, 404, "NOT_FOUND", "Saved search not found."); }
  const session = await requireSession(request); if (!isSession(session)) return session;
  try { const search = await requestClient(request).getSavedSearch(session.token, { name }, request.headers.get("x-request-id") ?? undefined); return jsonSuccess(request, { search }); }
  catch (error) { return upstreamFailure(request, error); }
}
export async function DELETE(request: Request, context: { params: Promise<{ name: string }> }) {
  const name = namePart((await context.params).name); if (!name) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid saved search name.");
  const security = await csrfFailure(request); if (security) return security;
  if (webDataMode() === "fixtures") return deleteFixtureSavedSearch(name) ? jsonSuccess(request, { deleted: true }) : jsonFailure(request, 404, "NOT_FOUND", "Saved search not found.");
  const session = await requireSession(request); if (!isSession(session)) return session;
  try { await requestClient(request).deleteSavedSearch(session.token, { name }, request.headers.get("x-request-id") ?? undefined); return jsonSuccess(request, { deleted: true }); }
  catch (error) { return upstreamFailure(request, error); }
}
