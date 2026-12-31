/**
 * [INPUT]: 同源 BFF 响应、CSRF、写入数据和接口支持的幂等键。
 * [OUTPUT]: 受控的错误分类、请求标识、重试期限与结果待核对标志。
 * [POS]: 浏览器请求和服务端读取共用错误投影，写请求只发送一次。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
type Kind = "conflict" | "forbidden" | "invalid" | "unavailable";
export type FailureDetails = {
  status: number;
  requestId?: string;
  retryable: boolean;
  resyncRequired: boolean;
  retryAt?: number;
  uncertain: boolean;
};

export class WriteFailure extends Error implements FailureDetails {
  readonly status: number;
  readonly requestId?: string;
  readonly retryable: boolean;
  readonly retryAt?: number;
  readonly resyncRequired: boolean;
  readonly uncertain: boolean;

  constructor(readonly kind: Kind, readonly code?: string, details: Partial<FailureDetails> = {}) {
    super(kind);
    this.status = details.status ?? 0;
    this.requestId = details.requestId;
    this.retryable = details.retryable ?? false;
    this.retryAt = details.retryAt;
    this.resyncRequired = details.resyncRequired ?? false;
    this.uncertain = details.uncertain ?? false;
  }
}

function retryDeadline(value: string | null) {
  if (!value) return;
  const now = Date.now();
  const time = /^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value);
  if (Number.isSafeInteger(time) && time > now) return time;
}

function validId(value: unknown) {
  return typeof value === "string" && /^[A-Za-z0-9._-]{1,96}$/.test(value) ? value : undefined;
}

export async function readFailure(response: Response, writing = false): Promise<WriteFailure> {
  const { status, headers } = response;
  const error = (await response.json().catch(() => null))?.error;
  const code = typeof error?.code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code) ? error.code : undefined;
  return projectFailure(status, code, {
    requestId: validId(headers.get("x-request-id")) ?? error?.requestId,
    retryable: [429, 503, 504].includes(status) && error?.retryable !== false,
    retryAt: retryDeadline(headers.get("retry-after")),
    resyncRequired: status === 409 && error?.resyncRequired === true,
    uncertain: writing && (status === 0 || response.ok || (status >= 500 && status !== 501)),
  });
}

export function projectFailure(status: number, code?: string, details: Partial<FailureDetails> = {}) {
  const kind = [409, 412].includes(status) ? "conflict" : [401, 403, 404].includes(status) ? "forbidden"
    : [400, 413, 422].includes(status) ? "invalid" : "unavailable";
  return new WriteFailure(kind, code, { ...details, status, requestId: validId(details.requestId) });
}

export function asFailure(error: unknown, writing = false): WriteFailure {
  return error instanceof WriteFailure ? error : new WriteFailure("unavailable", undefined, { uncertain: writing, retryable: !writing });
}

export async function csrfToken(): Promise<string> {
  try {
    const csrf = await fetch("/api/auth/csrf", { cache: "no-store" });
    if (!csrf.ok) throw await readFailure(csrf);
    const proof = await csrf.json().catch(() => null);
    if (typeof proof?.data?.token !== "string" || !proof.data.token) {
      throw new WriteFailure("unavailable", undefined, { status: 502, requestId: validId(csrf.headers.get("x-request-id")) });
    }
    return proof.data.token;
  } catch (error) { throw asFailure(error); }
}

export async function browserWrite<T>(path: string, method: "POST" | "PATCH" | "PUT" | "DELETE", data: unknown, key?: string): Promise<T> {
  const token = await csrfToken();
  const body = JSON.stringify(data);
  try {
    const response = await fetch(path, {
      method, headers: { "content-type": "application/json", "x-csrf-token": token, ...(key ? { "idempotency-key": key } : {}) },
      body, redirect: "error",
    });
    if (!response.ok) throw await readFailure(response, true);
    if (response.status === 204) return undefined as T;
    const payload = await response.json().catch(() => null);
    if (!payload || typeof payload !== "object" || !("data" in payload)) {
      throw new WriteFailure("unavailable", undefined, { status: 502, requestId: validId(response.headers.get("x-request-id")), uncertain: true });
    }
    return payload.data as T;
  } catch (error) { throw asFailure(error, true); }
}
