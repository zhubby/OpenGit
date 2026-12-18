/**
 * [INPUT]: Same-origin request headers, CSRF cookie and method policy.
 * [OUTPUT]: Explicit security checks for browser-facing mutations.
 * [POS]: BFF security boundary before any upstream call.
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { cookies } from "next/headers";
import { jsonFailure } from "./errors";

export class RequestBodyTooLargeError extends Error {
  constructor() {
    super("The request body is too large.");
    this.name = "RequestBodyTooLargeError";
  }
}

/** Read a JSON body with a byte limit that also applies to chunked requests. */
export async function readJsonBody(request: Request, maxBytes = 8192): Promise<unknown> {
  const declared = request.headers.get("content-length");
  if (declared && /^\d+$/.test(declared) && Number(declared) > maxBytes) throw new RequestBodyTooLargeError();
  if (!request.body) return request.json();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new RequestBodyTooLargeError();
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

export function sameOrigin(request: Request): Response | null {
  const origin = request.headers.get("origin");
  if (!origin) return jsonFailure(request, 403, "FORBIDDEN", "A same-origin Origin header is required.");
  let requestOrigin: string;
  try {
    const configuredOrigin = process.env.WEB_ORIGIN?.trim();
    if (process.env.NODE_ENV === "production" && !configuredOrigin) {
      return jsonFailure(request, 503, "CONFIG_MISSING", "The Web origin is not configured.", true);
    }
    if (configuredOrigin) {
      requestOrigin = new URL(configuredOrigin).origin;
    } else {
      const requestUrl = new URL(request.url);
      const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",", 1)[0]?.trim() || requestUrl.protocol.replace(":", "");
      const forwardedHost = request.headers.get("x-forwarded-host")?.split(",", 1)[0]?.trim() || request.headers.get("host") || requestUrl.host;
      requestOrigin = `${forwardedProto}://${forwardedHost}`;
    }
  } catch {
    return jsonFailure(request, 400, "BAD_REQUEST", "Malformed request URL.");
  }
  if (origin !== requestOrigin) return jsonFailure(request, 403, "FORBIDDEN", "Cross-origin requests are not allowed.");
  return null;
}

export async function csrfFailure(request: Request): Promise<Response | null> {
  const originFailure = sameOrigin(request);
  if (originFailure) return originFailure;
  const store = await cookies();
  const cookie = store.get(process.env.NODE_ENV === "production" ? "__Host-opengit_csrf" : "opengit_csrf")?.value;
  const header = request.headers.get("x-csrf-token");
  if (!cookie || !header || cookie.length < 32 || cookie !== header) {
    return jsonFailure(request, 403, "CSRF_REQUIRED", "A valid CSRF token is required.");
  }
  return null;
}
