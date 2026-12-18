/**
 * [INPUT]: Current session and CSRF-protected logout request.
 * [OUTPUT]: Session and cookie revocation with 204.
 * [POS]: BFF session lifecycle endpoint.
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { csrfFailure } from "@/lib/api/security";
import { currentSession, deleteCurrentSession } from "@/lib/auth/session";
import { jsonFailure, noContent } from "@/lib/api/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const failure = await csrfFailure(request);
  if (failure) return failure;
  if (!(await currentSession())) return jsonFailure(request, 401, "UNAUTHORIZED", "A valid session is required.");
  await deleteCurrentSession();
  const response = noContent(request);
  response.cookies.delete(process.env.NODE_ENV === "production" ? "__Host-opengit_csrf" : "opengit_csrf");
  return response;
}
