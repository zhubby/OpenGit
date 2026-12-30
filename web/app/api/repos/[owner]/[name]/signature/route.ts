/**
 * [INPUT]: 仓库和待验证提交引用。
 * [OUTPUT]: 签名者、指纹和验证状态。
 * [POS]: VerifySignature 固定 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, repoName, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string }> }) { const session = await requireSession(request); if (!isSession(session)) return session; const { owner, name } = await context.params; const repo = repoName(owner, name); const oid = new URL(request.url).searchParams.get("oid"); if (!repo || !oid || !/^[0-9a-fA-F]{7,64}$/.test(oid)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid signature query."); try { return jsonSuccess(request, { signature: await requestClient(request).verifySignature(session.token, { repo, revision: oid }, request.headers.get("x-request-id") ?? undefined) }); } catch (error) { return upstreamFailure(request, error); } }
