/**
 * [INPUT]: Issue 附件上传请求或 OpenGit 附件元数据。
 * [OUTPUT]: 有界上传、完整性校验及安全的附件投影。
 * [POS]: Issue/评论附件 BFF 共用的流式边界。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { createHash } from "node:crypto";
import * as grpc from "@grpc/grpc-js";
import { OpenGitGrpcError, type ReadonlyOpenGitClient } from "@/lib/opengit/grpc";

export const MAX_ISSUE_ATTACHMENT_BYTES = 64 * 1024 * 1024;

export type IssueAttachment = {
  id: string;
  repo: string;
  number: string;
  comment: string;
  name: string;
  size: string;
  sha256: string;
  contentType: string;
  author: string;
  created: string;
  bound: boolean;
};

export function attachmentName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && Buffer.byteLength(value, "utf8") <= 255
    && !/[\\/\u0000-\u001f\u007f]/.test(value) && value !== "." && value !== "..";
}

export function projectIssueAttachment(value: Record<string, unknown>): IssueAttachment {
  return {
    id: String(value.id ?? ""), repo: String(value.repo ?? ""), number: String(value.number ?? "0"),
    comment: String(value.comment ?? "0"), name: String(value.name ?? ""), size: String(value.size ?? "0"),
    sha256: String(value.sha256 ?? ""), contentType: String(value.contentType ?? value.content_type ?? "application/octet-stream"),
    author: String(value.author ?? ""), created: String(value.created ?? "0"), bound: value.bound === true,
  };
}

function writeChunk(stream: grpc.ClientWritableStream<Record<string, unknown>>, value: Record<string, unknown>): Promise<void> {
  return new Promise((resolve, reject) => stream.write(value, (error: Error | null) => error ? reject(error) : resolve()));
}

export async function uploadIssueAttachment(
  client: ReadonlyOpenGitClient,
  token: string,
  requestId: string | undefined,
  request: Request,
  metadata: { repo: string; name: string; size: string; sha256: string; contentType: string },
): Promise<Record<string, unknown>> {
  if (!request.body) throw new OpenGitGrpcError(grpc.status.INVALID_ARGUMENT);
  const expectedSize = BigInt(metadata.size);
  if (expectedSize < BigInt(1) || expectedSize > BigInt(MAX_ISSUE_ATTACHMENT_BYTES) || !/^[0-9a-f]{64}$/.test(metadata.sha256)) {
    throw new OpenGitGrpcError(grpc.status.INVALID_ARGUMENT);
  }
  let cancel = () => {};
  const result = new Promise<Record<string, unknown>>((resolve, reject) => {
    const stream = client.uploadIssueAttachment(token, requestId, (error, response) => error ? reject(new OpenGitGrpcError(error.code)) : resolve(response));
    cancel = () => { try { stream.cancel(); } catch { /* stream already ended */ } };
    request.signal.addEventListener("abort", cancel, { once: true });
    void (async () => {
      const hash = createHash("sha256");
      let size = BigInt(0);
      try {
        await writeChunk(stream, { meta: { repo: metadata.repo, name: metadata.name, size: metadata.size, sha256: metadata.sha256, contentType: metadata.contentType } });
        const reader = request.body!.getReader();
        try {
          for (;;) {
            const part = await reader.read();
            if (part.done) break;
            for (let offset = 0; offset < part.value.byteLength; offset += 65536) {
              const chunk = part.value.subarray(offset, Math.min(offset + 65536, part.value.byteLength));
              size += BigInt(chunk.byteLength);
              if (size > expectedSize || size > BigInt(MAX_ISSUE_ATTACHMENT_BYTES)) throw new OpenGitGrpcError(grpc.status.OUT_OF_RANGE);
              hash.update(chunk);
              await writeChunk(stream, { data: Buffer.from(chunk) });
            }
          }
        } finally { reader.releaseLock(); }
        if (size !== expectedSize || hash.digest("hex") !== metadata.sha256) throw new OpenGitGrpcError(grpc.status.INVALID_ARGUMENT);
        stream.end();
      } catch (error) { cancel(); reject(error); }
    })();
  });
  return result.finally(() => request.signal.removeEventListener("abort", cancel));
}
