/**
 * [INPUT]: Issue 附件 ID 与仓库路径。
 * [OUTPUT]: 经过工作项/仓库权限复核的二进制附件。
 * [POS]: 私有附件下载 BFF，直链不能绕过会话。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { createHash } from "node:crypto";
import { jsonFailure } from "@/lib/api/errors";
import { isSession, repoName, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { projectIssueAttachment } from "@/lib/issues/attachments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string; id: string }> }) {
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name, id } = await context.params; const repo = repoName(owner, name);
  if (!repo || !/^[a-f0-9]{32,128}$/.test(id) || new URL(request.url).searchParams.size) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid attachment path.");
  try {
    const client = requestClient(request); const requestId = request.headers.get("x-request-id") ?? undefined;
    const listed = await client.listIssueAttachments(session.token, { repo, number: "0" }, requestId);
    const all = Array.isArray(listed.attachments) ? listed.attachments.map(projectIssueAttachment) : [];
    const entry = all.find(item => item.id === id);
    if (!entry || !entry.bound) return jsonFailure(request, 404, "NOT_FOUND", "Attachment not found.");
    if (!/^(?:0|[1-9]\d*)$/.test(entry.size) || !/^[0-9a-f]{64}$/.test(entry.sha256)) return jsonFailure(request, 502, "UPSTREAM_UNAVAILABLE", "Attachment metadata is invalid.");
    const source = client.downloadIssueAttachment(session.token, { repo, id }, requestId); source.on("error", () => {});
    const iterator = source[Symbol.asyncIterator](); const hash = createHash("sha256"); let total = BigInt(0); let cancelled = false;
    const cancel = () => { if (!cancelled) { cancelled = true; source.cancel(); } };
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const next = await iterator.next();
          if (next.done) {
            if (total !== BigInt(entry.size) || hash.digest("hex") !== entry.sha256) throw new Error("Attachment checksum failed.");
            controller.close(); return;
          }
          const value = next.value?.data;
          if (!(value instanceof Uint8Array)) throw new Error("Invalid attachment frame.");
          const chunk = new Uint8Array(value); total += BigInt(chunk.byteLength);
          if (total > BigInt(entry.size) || chunk.byteLength > 1024 * 1024) throw new Error("Attachment size failed.");
          hash.update(chunk); controller.enqueue(chunk);
        } catch { cancel(); controller.error(new Error("Attachment download failed.")); }
      },
      cancel,
    });
    const fallback = entry.name.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 160) || "opengit-attachment";
    return new Response(body, { headers: { "content-type": entry.contentType || "application/octet-stream", "content-disposition": `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(entry.name)}`, "content-length": entry.size, "x-content-sha256": entry.sha256, "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
  } catch (error) { return upstreamFailure(request, error); }
}
