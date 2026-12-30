/**
 * [INPUT]: Anonymous or session-bound CSRF bootstrap request.
 * [OUTPUT]: A non-HttpOnly CSRF cookie and matching JSON token.
 * [POS]: BFF mutation preflight endpoint.
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { cookies } from "next/headers";
import { jsonSuccess } from "@/lib/api/errors";
import { secureCookies } from "@/lib/auth/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const token = crypto.randomUUID() + crypto.randomUUID().replaceAll("-", "");
  const name = secureCookies() ? "__Host-opengit_csrf" : "opengit_csrf";
  (await cookies()).set(name, token, {
    httpOnly: false,
    secure: secureCookies(),
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60,
  });
  return jsonSuccess(request, { token });
}
