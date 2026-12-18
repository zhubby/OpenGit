/**
 * [INPUT]: Opaque Web session cookie.
 * [OUTPUT]: Minimal session projection or 401.
 * [POS]: Authenticated BFF session endpoint.
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { currentSession } from "@/lib/auth/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await currentSession();
  if (!session) return jsonFailure(request, 401, "UNAUTHORIZED", "A valid session is required.");
  return jsonSuccess(request, {
    login: session.login,
    expiresAt: new Date(session.expiresAt).toISOString(),
  });
}
