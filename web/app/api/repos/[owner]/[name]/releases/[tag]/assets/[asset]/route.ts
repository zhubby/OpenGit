/**
 * [INPUT]: 已认证会话、编码标签和附件键、浏览器取消信号。
 * [OUTPUT]: 真实附件二进制、安全文件名和完整摘要，末块校验失败不成功结束。
 * [POS]: 固定 Download BFF，首块前验证权限，背压和取消释放共享流名额。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { createHash } from "node:crypto";
import * as grpc from "@grpc/grpc-js";
import { jsonFailure } from "@/lib/api/errors";
import { isSession, repoName, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { OpenGitGrpcError } from "@/lib/opengit/grpc";
import { decodeReleaseKey } from "@/lib/releases-live/contracts";
import { nextAssetFrame, verifiedAssetBody } from "@/lib/releases-live/download";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string; tag: string; asset: string }> }) {
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name, tag: tagKey, asset: assetKey } = await context.params;
  const repo = repoName(owner, name); const tag = decodeReleaseKey(tagKey); const asset = decodeReleaseKey(assetKey);
  if (!repo || !tag || !asset || /[/\\]/.test(asset) || new URL(request.url).searchParams.size) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid asset path.");
  try {
    const client = requestClient(request); const requestId = request.headers.get("x-request-id") ?? undefined;
    await client.getRelease(session.token, { repo, tag }, requestId);
    const result = await client.listAssets(session.token, { repo, tag }, requestId);
    const entry = Array.isArray(result.assets) ? result.assets.find(item => item.name === asset) : undefined;
    if (!entry) return jsonFailure(request, 404, "NOT_FOUND", "Asset not found.");
    const size = String(entry.size ?? ""); const digest = String(entry.sha256 ?? "");
    if (!/^(?:0|[1-9]\d*)$/.test(size) || !/^[0-9a-f]{64}$/.test(digest)) return jsonFailure(request, 502, "UPSTREAM_UNAVAILABLE", "Asset metadata is invalid.");
    if (BigInt(size) > BigInt(1024 * 1024 * 1024)) return jsonFailure(request, 413, "BAD_REQUEST", "Asset exceeds the Web download limit.");
    const source = client.download(session.token, { repo, tag, name: asset }, requestId);
    source.on("error", () => {});
    const cancel = () => source.cancel();
    const iterator = source[Symbol.asyncIterator]();
    let first;
    try { first = await nextAssetFrame(iterator, cancel, request.signal); }
    catch (error) { cancel(); throw error && typeof error === "object" && "code" in error ? new OpenGitGrpcError(Number(error.code) as grpc.status) : new OpenGitGrpcError(grpc.status.UNAVAILABLE); }
    if (first.done && (size !== "0" || digest !== createHash("sha256").digest("hex"))) { cancel(); return jsonFailure(request, 502, "UPSTREAM_UNAVAILABLE", "Asset checksum failed."); }
    const fallback = asset.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 160) || "opengit-asset";
    const encoded = encodeURIComponent(asset).replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
    const body = verifiedAssetBody(iterator, first, BigInt(size), digest, cancel, request.signal);
    return new Response(body, { headers: { "content-type": "application/octet-stream", "content-disposition": `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`, "content-length": size, "content-digest": `sha-256=:${Buffer.from(digest, "hex").toString("base64")}:`, "x-content-sha256": digest, "cache-control": "private, no-store", "x-content-type-options": "nosniff", "accept-ranges": "none" } });
  } catch (error) { return upstreamFailure(request, error); }
}

export async function DELETE(request: Request, context: { params: Promise<{ owner: string; name: string; tag: string; asset: string }> }) {
  const csrf = await (await import("@/lib/api/security")).csrfFailure(request); if (csrf) return csrf;
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name, tag: tagKey, asset: assetKey } = await context.params;
  const repo = repoName(owner, name); const tag = decodeReleaseKey(tagKey); const asset = decodeReleaseKey(assetKey);
  if (!repo || !tag || !asset || /[/\\]/.test(asset) || new URL(request.url).searchParams.size) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid asset path.");
  try { await requestClient(request).deleteAsset(session.token, { repo, tag, name: asset }, request.headers.get("x-request-id") ?? undefined); return new Response(null, { status: 204 }); }
  catch (error) { return upstreamFailure(request, error); }
}
