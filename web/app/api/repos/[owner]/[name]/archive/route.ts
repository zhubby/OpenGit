/**
 * [INPUT]: 当前会话、仓库路径、已校验版本与浏览器取消信号。
 * [OUTPUT]: 先校验可见性及上游首块，再返回 tar 下载或明确 HTTP 错误。
 * [POS]: P0 源码归档边界，禁止将异步权限拒绝伪装为成功下载。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import * as grpc from "@grpc/grpc-js";
import { jsonFailure } from "@/lib/api/errors";
import { isSession, repoName, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { OpenGitConfigError, OpenGitGrpcError, openGitClient } from "@/lib/opengit/grpc";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
function safeFilename(owner: string, name: string, revision: string): string {
  const value = `${owner}-${name}-${revision}`.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 160);
  return `${value || "opengit-archive"}.tar`;
}
export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string }> }) {
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name } = await context.params; const repo = repoName(owner, name); if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path.");
  const url = new URL(request.url); for (const key of url.searchParams.keys()) if (key !== "ref" || url.searchParams.getAll(key).length !== 1) return jsonFailure(request, 400, "BAD_REQUEST", "Unknown query parameter.");
  const revision = url.searchParams.get("ref")?.trim(); if (!revision || revision.length > 256 || /[\u0000-\u001f\u007f]/.test(revision)) return jsonFailure(request, 400, "BAD_REQUEST", "A valid ref is required.");
  const requestId = request.headers.get("x-request-id") ?? undefined;
  let source: grpc.ClientReadableStream<Record<string, unknown>>;
  let first: Record<string, unknown> | undefined;
  try {
    const client = openGitClient();
    await client.getRepository(session.token, { repo }, requestId);
    source = client.archive(session.token, { repo, action: "archive", revision }, requestId) as unknown as grpc.ClientReadableStream<Record<string, unknown>>;
    // 取消后的 gRPC 错误可晚于首块握手结束，保留监听避免未处理 error。
    source.on("error", () => {});
    first = await new Promise((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        request.signal.removeEventListener("abort", abort);
        source.removeListener("data", data); source.removeListener("end", end); source.removeListener("error", error);
      };
      const data = (chunk: Record<string, unknown>) => { source.pause(); finish(); resolve(chunk); };
      const end = () => { finish(); resolve(undefined); };
      const error = (cause: grpc.ServiceError) => { finish(); reject(new OpenGitGrpcError(cause.code)); };
      const abort = () => { finish(); source.cancel(); reject(new OpenGitGrpcError(grpc.status.CANCELLED)); };
      const timer = setTimeout(() => { finish(); source.cancel(); reject(new OpenGitGrpcError(grpc.status.DEADLINE_EXCEEDED)); }, 5_000);
      source.once("data", data); source.once("end", end); source.once("error", error);
      request.signal.addEventListener("abort", abort, { once: true });
      if (request.signal.aborted) abort();
    });
  }
  catch (error) { return error instanceof OpenGitConfigError ? jsonFailure(request, 503, "CONFIG_MISSING", "OpenGit upstream is not configured.", true) : upstreamFailure(request, error); }
  let total = 0; const max = 1024 * 1024 * 1024; let closed = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const close = () => { if (closed) return; closed = true; try { controller.close(); } catch {} };
      const write = (chunk: Record<string, unknown>) => { if (closed) return; const data = chunk?.data; const bytes = data instanceof Uint8Array ? data : Buffer.isBuffer(data) ? data : new Uint8Array(); total += bytes.byteLength; if (total > max) { source.cancel(); try { controller.error(new Error("archive too large")); } catch {} close(); return; } try { controller.enqueue(bytes); } catch { source.cancel(); close(); } if ((controller.desiredSize ?? 0) <= 0) source.pause(); };
      source.on("data", write);
      source.on("end", close); source.on("error", () => { try { controller.error(new Error("archive failed")); } catch {} close(); });
      request.signal.addEventListener("abort", () => { source.cancel(); close(); }, { once: true });
      if (request.signal.aborted) { source.cancel(); close(); }
      else if (first) write(first); else close();
    },
    pull() { if (!closed) source.resume(); },
    cancel() { source.cancel(); closed = true; },
  });
  return new Response(body, { headers: { "content-type": "application/x-tar", "content-disposition": `attachment; filename="${safeFilename(owner, name, revision)}"`, "accept-ranges": "none", "cache-control": "private, no-store", "x-content-type-options": "nosniff", ...(requestId ? { "x-request-id": requestId } : {}) } });
}
