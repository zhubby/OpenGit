/**
 * [INPUT]: 当前完整个人会话、共享令牌规格和令牌 ID。
 * [OUTPUT]: 本人令牌摘要，创建时仅返回一次明文令牌。
 * [POS]: PAT 与服务令牌管理 BFF，禁止把明文写入持久会话。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { isTokenSpec, tokenSummaries, type CreatedToken } from "@/lib/account/tokens";
import { jsonFailure, jsonSuccess, noContent } from "@/lib/api/errors";
import { isSession, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody } from "@/lib/api/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  try {
    const result = await requestClient(request).listTokens(session.token, request.headers.get("x-request-id") ?? undefined);
    return jsonSuccess(request, { tokens: tokenSummaries(result.tokens) });
  } catch (error) { return upstreamFailure(request, error); }
}

export async function POST(request: Request) {
  const denied = await csrfFailure(request);
  if (denied) return denied;
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const body = await readJsonBody(request, 8192).catch(() => null);
  if (!isTokenSpec(body)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid token body.");
  try {
    const result = await requestClient(request).mintToken(session.token, body, request.headers.get("x-request-id") ?? undefined);
    return jsonSuccess<CreatedToken>(request, {
      token: String(result.token ?? ""), id: String(result.id ?? ""), expires: String(result.expires ?? "0"), service: body.service,
    }, 201);
  } catch (error) { return upstreamFailure(request, error); }
}

export async function DELETE(request: Request) {
  const denied = await csrfFailure(request);
  if (denied) return denied;
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const id = new URL(request.url).searchParams.get("id");
  if (!id || !/^[a-f0-9]{32}$/.test(id)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid token id.");
  try {
    await requestClient(request).revokeToken(session.token, { id }, request.headers.get("x-request-id") ?? undefined);
    return noContent(request);
  } catch (error) { return upstreamFailure(request, error); }
}
