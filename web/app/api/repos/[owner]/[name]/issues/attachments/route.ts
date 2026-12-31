/**
 * [INPUT]: 已认证 Issue 附件元数据、可选 Base64url 文件名和原始字节流。
 * [OUTPUT]: OpenGit 已校验的临时/未绑定附件摘要。
 * [POS]: Issue 附件流式上传 BFF，绑定由 Issue 或评论写入原子完成。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { decodeAssetNameHeader } from "@/lib/releases-live/write";
import { csrfFailure } from "@/lib/api/security";
import { isSession, repoName, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { attachmentName, MAX_ISSUE_ATTACHMENT_BYTES, projectIssueAttachment, uploadIssueAttachment } from "@/lib/issues/attachments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ owner: string; name: string }> }) {
  const csrf = await csrfFailure(request); if (csrf) return csrf;
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name } = await context.params; const repo = repoName(owner, name);
  const size = request.headers.get("x-attachment-size");
  const encoded = request.headers.get("x-attachment-name-b64url");
  const plain = request.headers.get("x-attachment-name");
  const filename = encoded === null ? plain : plain === null ? decodeAssetNameHeader(encoded) : null;
  const contentType = request.headers.get("x-attachment-content-type") || "application/octet-stream";
  const digest = request.headers.get("x-attachment-sha256") || "";
  if (!repo || !attachmentName(filename) || !size || !/^\d+$/.test(size) || BigInt(size) < BigInt(1) || BigInt(size) > BigInt(MAX_ISSUE_ATTACHMENT_BYTES) || !/^[0-9a-f]{64}$/.test(digest) || !/^[\x20-\x7e]{1,128}$/.test(contentType)) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid attachment metadata.");
  }
  try {
    const attachment = await uploadIssueAttachment(requestClient(request), session.token, request.headers.get("x-request-id") ?? undefined, request, { repo, name: filename, size, sha256: digest, contentType });
    return jsonSuccess(request, { attachment: projectIssueAttachment(attachment) }, 201);
  } catch (error) { return upstreamFailure(request, error); }
}
