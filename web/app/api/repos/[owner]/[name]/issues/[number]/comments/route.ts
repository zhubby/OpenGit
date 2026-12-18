/**
 * [INPUT]: Authenticated issue comment body and idempotency key.
 * [OUTPUT]: Redacted newly-created comment.
 * [POS]: Explicit Issue comment mutation boundary.
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { csrfFailure, readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
import { isSession, positiveInt, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request, context: { params: Promise<{ owner: string; name: string; number: string }> }) {
  const csrf = await csrfFailure(request); if (csrf) return csrf;
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name, number } = await context.params; const repo = `${owner}/${name}`; const itemNumber = positiveInt(number); if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(owner) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(name) || !itemNumber) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid issue path.");
  const idempotencyKey = request.headers.get("idempotency-key"); if (!idempotencyKey || !/^[\x20-\x7e]{1,128}$/.test(idempotencyKey)) return jsonFailure(request, 400, "BAD_REQUEST", "A valid idempotency key is required.");
  let body: unknown; try { body = await readJsonBody(request); } catch (error) { if (error instanceof RequestBodyTooLargeError) return jsonFailure(request, 413, "BAD_REQUEST", error.message); return jsonFailure(request, 400, "BAD_REQUEST", "The request body must be JSON."); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid comment body.");
  const value = body as Record<string, unknown>; if (Object.keys(value).some((field) => field !== "body" && field !== "replyTo") || typeof value.body !== "string" || !value.body.trim() || (value.replyTo !== undefined && (typeof value.replyTo !== "string" || (value.replyTo && !positiveInt(value.replyTo))))) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid comment body.");
  try { const comment = await requestClient(request).comment(session.token, { repo, number: itemNumber, id: "0", body: value.body, replyTo: value.replyTo ?? "0" }, request.headers.get("x-request-id") ?? undefined, idempotencyKey); return jsonSuccess(request, { comment: { id: String(comment.id ?? "0"), author: String(comment.author ?? ""), body: String(comment.body ?? ""), replyTo: String(comment.replyTo ?? comment.reply_to ?? "0"), created: String(comment.created ?? "0") } }, 201); } catch (error) { return upstreamFailure(request, error); }
}
