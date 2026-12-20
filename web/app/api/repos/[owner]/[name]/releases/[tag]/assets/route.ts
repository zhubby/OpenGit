/**
 * [INPUT]: 已认证会话、发布标签和原始附件字节流。
 * [OUTPUT]: 已校验的真实 Asset 摘要，超过 1 GiB 或摘要不一致时拒绝。
 * [POS]: Release 上传 BFF，执行同源 CSRF、背压与上游权限校验。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { csrfFailure } from "@/lib/api/security";
import { isSession, repoName, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { decodeReleaseKey, projectAsset } from "@/lib/releases-live/contracts";
import { assetDigest, assetName, decodeAssetNameHeader, MAX_ASSET_BYTES, uploadAsset } from "@/lib/releases-live/write";

export const runtime = "nodejs"; export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ owner: string; name: string; tag: string }> }) {
  const csrf = await csrfFailure(request); if (csrf) return csrf;
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name, tag: key } = await context.params; const repo = repoName(owner, name); const tag = decodeReleaseKey(key);
  const filename = decodeAssetNameHeader(request.headers.get("x-asset-name-b64url"), request.headers.get("x-asset-name")); const size = request.headers.get("x-asset-size"); const digest = request.headers.get("x-asset-sha256") ?? "";
  if (!repo || !tag || !assetName(filename) || !size || !/^(?:0|[1-9]\d*)$/.test(size) || BigInt(size) > BigInt(MAX_ASSET_BYTES) || !assetDigest(digest)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid asset metadata.");
  try {
    const asset = await uploadAsset(requestClient(request), session.token, request.headers.get("x-request-id") ?? undefined, request, { repo, tag, name: filename, size, sha256: digest });
    return jsonSuccess(request, { asset: projectAsset(asset) }, 201);
  } catch (error) { return upstreamFailure(request, error); }
}
