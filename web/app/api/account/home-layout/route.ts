/**
 * [INPUT]: 本人会话、同源 CSRF 请求和主页区块顺序及版本号。
 * [OUTPUT]: 版本化主页布局读取与更新投影。
 * [POS]: P2-3 主页布局 BFF，仅调用固定的本人布局 RPC。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { requireSession, isSession, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { openGitClient } from "@/lib/opengit/grpc";
import { homeLayoutInput, projectHomeLayout } from "@/lib/account/home-layout";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  try { return jsonSuccess(request, projectHomeLayout(await openGitClient().getHomeLayout(session.token))); }
  catch (error) { return upstreamFailure(request, error); }
}

export async function PUT(request: Request) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const security = await csrfFailure(request);
  if (security) return security;
  let body: unknown;
  try { body = await readJsonBody(request, 2048); }
  catch (error) { return jsonFailure(request, error instanceof RequestBodyTooLargeError ? 413 : 400, "BAD_REQUEST", "A valid bounded JSON body is required."); }
  const input = homeLayoutInput(body);
  if (!input) return jsonFailure(request, 400, "BAD_REQUEST", "Home layout is invalid.");
  try { return jsonSuccess(request, projectHomeLayout(await openGitClient().updateHomeLayout(session.token, input))); }
  catch (error) { return upstreamFailure(request, error); }
}
