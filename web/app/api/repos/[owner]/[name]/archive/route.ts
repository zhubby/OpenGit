/**
 * [INPUT]: Authenticated repository path and a validated revision.
 * [OUTPUT]: Backpressured tar archive stream from OpenGit.
 * [POS]: P0 source archive download boundary.
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import * as grpc from "@grpc/grpc-js";
import { jsonFailure } from "@/lib/api/errors";
import { isSession, repoName, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { OpenGitConfigError, openGitClient } from "@/lib/opengit/grpc";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
function safeFilename(owner: string, name: string, revision: string): string {
  const value = `${owner}-${name}-${revision}`.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 160);
  return `${value || "opengit-archive"}.tar`;
}
export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string }> }) {
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name } = await context.params; const repo = repoName(owner, name); if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path.");
  const url = new URL(request.url); for (const key of url.searchParams.keys()) if (key !== "ref") return jsonFailure(request, 400, "BAD_REQUEST", "Unknown query parameter.");
  const revision = url.searchParams.get("ref")?.trim(); if (!revision || revision.length > 256 || /[\u0000-\u001f\u007f]/.test(revision)) return jsonFailure(request, 400, "BAD_REQUEST", "A valid ref is required.");
  const requestId = request.headers.get("x-request-id") ?? undefined;
  let source: grpc.ClientReadableStream<Record<string, unknown>>;
  try { source = openGitClient().archive(session.token, { repo, action: "archive", revision }, requestId) as unknown as grpc.ClientReadableStream<Record<string, unknown>>; }
  catch (error) { return error instanceof OpenGitConfigError ? jsonFailure(request, 503, "CONFIG_MISSING", "OpenGit upstream is not configured.", true) : upstreamFailure(request, error); }
  let total = 0; const max = 1024 * 1024 * 1024; let closed = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const close = () => { if (closed) return; closed = true; try { controller.close(); } catch {} };
      source.on("data", (chunk) => { if (closed) return; const data = chunk?.data; const bytes = data instanceof Uint8Array ? data : Buffer.isBuffer(data) ? data : new Uint8Array(); total += bytes.byteLength; if (total > max) { source.cancel(); try { controller.error(new Error("archive too large")); } catch {} close(); return; } try { controller.enqueue(bytes); } catch { source.cancel(); close(); } });
      source.on("end", close); source.on("error", () => { try { controller.error(new Error("archive failed")); } catch {} close(); });
      request.signal.addEventListener("abort", () => { source.cancel(); close(); }, { once: true });
    },
    cancel() { source.cancel(); closed = true; },
  });
  return new Response(body, { headers: { "content-type": "application/x-tar", "content-disposition": `attachment; filename="${safeFilename(owner, name, revision)}"`, "accept-ranges": "none", "cache-control": "private, no-store", "x-content-type-options": "nosniff", ...(requestId ? { "x-request-id": requestId } : {}) } });
}
