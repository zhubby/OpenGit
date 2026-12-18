/**
 * [INPUT]: Authenticated notification id and CSRF proof.
 * [OUTPUT]: Empty response after marking one notification as read.
 * [POS]: Explicit notification mutation boundary.
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { csrfFailure, readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
import { jsonFailure, noContent } from "@/lib/api/errors";
import { isSession, positiveInt, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const csrf = await csrfFailure(request);
  if (csrf) return csrf;

  const session = await requireSession(request);
  if (!isSession(session)) return session;

  let body: unknown;
  try { body = await readJsonBody(request); }
  catch (error) { if (error instanceof RequestBodyTooLargeError) return jsonFailure(request, 413, "BAD_REQUEST", error.message); return jsonFailure(request, 400, "BAD_REQUEST", "The request body must be JSON."); }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Only a notification id is accepted.");
  }
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== "id") {
    return jsonFailure(request, 400, "BAD_REQUEST", "Only a notification id is accepted.");
  }
  const id = positiveInt((body as { id?: unknown }).id as string | null);
  if (!id) return jsonFailure(request, 400, "BAD_REQUEST", "A positive notification id is required.");

  try {
    await requestClient(request).markRead(
      session.token,
      { id },
      request.headers.get("x-request-id") ?? undefined,
    );
    return noContent(request);
  } catch (error) {
    return upstreamFailure(request, error);
  }
}
