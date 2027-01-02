/**
 * [INPUT]: 路由请求上下文和包含导入字段、来源许可与访问失败在内的 API 错误码。
 * [OUTPUT]: 包含同一请求复用的标识与可本地化错误码的稳定 JSON 响应。
 * [POS]: BFF 统一响应边界，不暴露上游错误详情。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { NextResponse } from "next/server";

export type ApiErrorCode =
  | "CONFIG_MISSING"
  | "METHOD_NOT_ALLOWED"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "BAD_REQUEST"
  | "IMPORT_SOURCE_INVALID"
  | "IMPORT_SOURCE_BLOCKED"
  | "IMPORT_SOURCE_DENIED"
  | "IMPORT_SOURCE_LIMITED"
  | "IMPORT_SOURCE_UNAVAILABLE"
  | "IMPORT_CREDENTIAL_MISMATCH"
  | "IMPORT_OWNER_INVALID"
  | "IMPORT_NAME_INVALID"
  | "IMPORT_BRANCH_INVALID"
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

const generatedIds = new WeakMap<Request, string>();

export function requestId(request: Request): string {
  const supplied = request.headers.get("x-request-id");
  if (supplied && /^[A-Za-z0-9._-]{1,96}$/.test(supplied)) return supplied;
  const id = generatedIds.get(request) ?? crypto.randomUUID();
  generatedIds.set(request, id);
  return id;
}

export function jsonFailure(
  request: Request,
  status: number,
  code: ApiErrorCode,
  message: string,
  retryable = false,
  resyncRequired = false,
  requestIdOverride?: string,
): NextResponse<ApiFailure> {
  const id = requestIdOverride && /^[A-Za-z0-9._-]{1,96}$/.test(requestIdOverride)
    ? requestIdOverride
    : requestId(request);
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
