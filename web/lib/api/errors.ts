/**
 * [INPUT]: Route Handler request context and normalized API failures.
 * [OUTPUT]: Stable JSON envelopes with a request identifier.
 * [POS]: Shared BFF response boundary. It never exposes upstream details.
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { NextResponse } from "next/server";

export type ApiErrorCode =
  | "CONFIG_MISSING"
  | "METHOD_NOT_ALLOWED"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "BAD_REQUEST"
  | "NOT_FOUND"
  | "CONFLICT"
  | "PRECONDITION_FAILED"
  | "CSRF_REQUIRED"
  | "UPSTREAM_UNAVAILABLE"
  | "UPSTREAM_NOT_IMPLEMENTED";

export type ApiError = {
  code: ApiErrorCode;
  message: string;
  requestId: string;
  retryable: boolean;
  resyncRequired?: boolean;
};

export type ApiFailure = { error: ApiError };

export function requestId(request: Request): string {
  const supplied = request.headers.get("x-request-id");
  if (supplied && /^[A-Za-z0-9._-]{1,96}$/.test(supplied)) return supplied;
  return crypto.randomUUID();
}

export function jsonFailure(
  request: Request,
  status: number,
  code: ApiErrorCode,
  message: string,
  retryable = false,
  resyncRequired = false,
): NextResponse<ApiFailure> {
  const id = requestId(request);
  return NextResponse.json(
    { error: { code, message, requestId: id, retryable, ...(resyncRequired ? { resyncRequired: true } : {}) } },
    {
      status,
      headers: {
        "cache-control": "private, no-store",
        "x-request-id": id,
        "x-content-type-options": "nosniff",
      },
    },
  );
}

export function jsonSuccess<T>(request: Request, data: T, status = 200, meta?: Record<string, unknown>): NextResponse<{ data: T; meta?: Record<string, unknown> }> {
  const id = requestId(request);
  return NextResponse.json(
    { data, ...(meta ? { meta } : {}) },
    {
      status,
      headers: {
        "cache-control": "private, no-store",
        "x-request-id": id,
        "x-content-type-options": "nosniff",
      },
    },
  );
}

export function noContent(request: Request): NextResponse<null> {
  const id = requestId(request);
  return new NextResponse(null, {
    status: 204,
    headers: { "cache-control": "private, no-store", "x-request-id": id },
  });
}
