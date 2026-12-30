/**
 * [INPUT]: 账号邮箱和同源 CSRF 证明。
 * [OUTPUT]: 恒定成功投影，避免账号枚举。
 * [POS]: 密码找回申请 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonSuccess } from "@/lib/api/errors";
import { requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody } from "@/lib/api/security";
import { accountEmail } from "@/lib/account/email";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const failure = await csrfFailure(request); if (failure) return failure;
  let body: unknown; try { body = await readJsonBody(request, 1024); } catch { return jsonSuccess(request, { accepted: true }, 202); }
  const email = body && typeof body === "object" && !Array.isArray(body) ? accountEmail(String((body as Record<string, unknown>).email ?? "")) : null;
  try { if (email) await requestClient(request).requestPasswordReset({ email }, request.headers.get("x-request-id") ?? undefined); } catch (error) { return upstreamFailure(request, error); }
  return jsonSuccess(request, { accepted: true }, 202);
}
