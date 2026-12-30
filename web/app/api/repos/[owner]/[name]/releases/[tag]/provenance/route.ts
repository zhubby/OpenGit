/**
 * [INPUT]: 已认证会话、发布标签。
 * [OUTPUT]: 目标提交、签名、检查和附件的脱敏来源证明。
 * [POS]: GetReleaseProvenance 的只读 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { decodeReleaseKey } from "@/lib/releases-live/contracts";
import { isSession, repoName, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
const signature = (value: unknown) => { const item = value && typeof value === "object" ? value as Record<string, unknown> : {}; return { signer: String(item.signer ?? ""), fingerprint: String(item.fingerprint ?? ""), verified: item.verified === true }; };
export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string; tag: string }> }) {
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name, tag: key } = await context.params; const repo = repoName(owner, name); const tag = decodeReleaseKey(key);
  if (!repo || !tag || new URL(request.url).searchParams.size) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid provenance path.");
  try { const result = await requestClient(request).getReleaseProvenance(session.token, { repo, tag }, request.headers.get("x-request-id") ?? undefined); return jsonSuccess(request, { repo, tag, oid: String(result.oid ?? ""), target: String(result.target ?? ""), author: String(result.author ?? ""), created: String(result.created ?? ""), published: String(result.published ?? ""), verified: result.verified === true, signature: signature(result.signature), tagOid: String(result.tagOid ?? result.tag_oid ?? ""), tagSignature: signature(result.tagSignature ?? result.tag_signature), checks: Array.isArray(result.checks) ? result.checks.map(value => ({ name: String(value.name ?? ""), status: String(value.status ?? ""), issuer: String(value.issuer ?? ""), oid: String(value.oid ?? "") })) : [] }); }
  catch (error) { return upstreamFailure(request, error); }
}
