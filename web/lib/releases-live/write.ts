/**
 * [INPUT]: 已认证会话、仓库发布字段和有界附件字节流。
 * [OUTPUT]: 真实 Release/Asset RPC 结果，拒绝越界、非法文件名和摘要不一致。
 * [POS]: Release 写入 BFF 共享校验与背压边界。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { createHash } from "node:crypto";
import * as grpc from "@grpc/grpc-js";
import { OpenGitGrpcError, type ReadonlyOpenGitClient } from "@/lib/opengit/grpc";

export const MAX_ASSET_BYTES = 1024 * 1024 * 1024;

export function releaseTag(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 240 && !/[\u0000-\u001f\u007f]/.test(value);
}

export function releaseText(value: unknown, max: number): value is string {
  return typeof value === "string" && Buffer.byteLength(value, "utf8") <= max;
}

export function releaseVersion(value: unknown): value is string {
  return typeof value === "string" && /^(?:0|[1-9]\d*)$/.test(value) && BigInt(value) <= BigInt("9223372036854775807");
}

export function assetName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && Buffer.byteLength(value, "utf8") < 256 && !/[\\/\u0000-\u001f\u007f]/.test(value) && value !== "." && value !== "..";
}

export function decodeAssetNameHeader(encoded: string | null, legacy: string | null): string | null {
  if (encoded !== null) {
    if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
    try {
      const value = Buffer.from(encoded, "base64url").toString("utf8");
      if (Buffer.from(value, "utf8").toString("base64url") !== encoded) return null;
      return value;
    } catch { return null; }
  }
  return legacy;
}

export function assetDigest(value: unknown): value is string {
  return typeof value === "string" && (value === "" || /^[0-9a-f]{64}$/.test(value));
}

type UploadResult = Record<string, unknown>;

function writeChunk(stream: grpc.ClientWritableStream<Record<string, unknown>>, value: Record<string, unknown>): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.write(value, (error?: Error | null) => error ? reject(error) : resolve());
  });
}

export async function uploadAsset(
  client: ReadonlyOpenGitClient,
  token: string,
  requestId: string | undefined,
  request: Request,
  metadata: { repo: string; tag: string; name: string; size: string; sha256: string },
): Promise<UploadResult> {
  if (!request.body) throw new OpenGitGrpcError(grpc.status.INVALID_ARGUMENT);
  if (!/^(?:0|[1-9]\d*)$/.test(metadata.size) || !assetDigest(metadata.sha256)) {
    throw new OpenGitGrpcError(grpc.status.INVALID_ARGUMENT);
  }
  const expectedSize = BigInt(metadata.size);
  if (expectedSize > BigInt(MAX_ASSET_BYTES)) throw new OpenGitGrpcError(grpc.status.OUT_OF_RANGE);
  let cancel = () => {};
  const result = new Promise<UploadResult>((resolve, reject) => {
    const stream = client.upload(token, requestId, (error, response) => error ? reject(new OpenGitGrpcError(error.code)) : resolve(response));
    cancel = () => { try { stream.cancel(); } catch { /* 已结束。 */ } };
    request.signal.addEventListener("abort", cancel, { once: true });
    void (async () => {
      const hash = createHash("sha256");
      let size = BigInt(0);
      try {
        await writeChunk(stream, { meta: metadata });
        const reader = request.body!.getReader();
        try {
          for (;;) {
            const part = await reader.read();
            if (part.done) break;
            for (let offset = 0; offset < part.value.byteLength; offset += 65536) {
              const chunk = part.value.subarray(offset, Math.min(offset + 65536, part.value.byteLength));
              size += BigInt(chunk.byteLength);
              if (size > expectedSize || size > BigInt(MAX_ASSET_BYTES)) throw new OpenGitGrpcError(grpc.status.OUT_OF_RANGE);
              hash.update(chunk);
              await writeChunk(stream, { data: Buffer.from(chunk) });
            }
          }
        } finally { reader.releaseLock(); }
        if (size !== expectedSize || (metadata.sha256 && hash.digest("hex") !== metadata.sha256)) throw new OpenGitGrpcError(grpc.status.INVALID_ARGUMENT);
        stream.end();
      } catch (error) { cancel(); reject(error); }
    })();
  });
  return result.finally(() => request.signal.removeEventListener("abort", cancel));
}
