/**
 * [INPUT]: SSE 请求中的仓库路径、epoch、Last-Event-ID 和未来上游事件。
 * [OUTPUT]: 经过校验的订阅参数、脱敏事件 envelope、SSE 帧和有界事件队列。
 * [POS]: 仓库范围 SSE 的服务端协议边界，不建立或模拟 gRPC 连接。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

export const SSE_EVENT_NAME = "opengit.event";
export const SSE_HEARTBEAT = ": heartbeat\n\n";
export const SSE_RESPONSE_HEADERS = {
  "cache-control": "private, no-store, no-transform",
  "content-type": "text/event-stream; charset=utf-8",
  "x-accel-buffering": "no",
  "x-content-type-options": "nosniff",
} as const;
export const MAX_EVENT_ID = BigInt("9223372036854775807");
export const MAX_EPOCH_LENGTH = 256;
export const MAX_QUEUE_ITEMS = 64;
export const MAX_QUEUE_BYTES = 256 * 1024;

export type PublicEvent = {
  id: string;
  repo: string;
  actor: string;
  action: string;
  number: string;
  created: string;
};

export type EventStreamRequest = {
  owner: string;
  name: string;
  repo: string;
  epoch: string;
  after: bigint;
};

export type EventRequestError = {
  message: string;
};

export type EventRequestValidation =
  | { ok: true; value: EventStreamRequest }
  | { ok: false; error: EventRequestError };

const REPOSITORY_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const DECIMAL_ID = /^(?:0|[1-9][0-9]*)$/;

function invalid(message: string): EventRequestValidation {
  return { ok: false, error: { message } };
}

export function isValidRepositorySegment(value: string): boolean {
  return value.length > 0 && value.length <= 128 && value !== "." && value !== ".." && REPOSITORY_SEGMENT.test(value);
}

/** Parse the wire cursor without converting it to a JavaScript Number. */
export function parseEventId(value: string | null | undefined): bigint | null {
  if (value === null || value === undefined || value === "") return BigInt(0);
  if (value.length > 19 || !DECIMAL_ID.test(value)) return null;
  try {
    const parsed = BigInt(value);
    return parsed <= MAX_EVENT_ID ? parsed : null;
  } catch {
    return null;
  }
}

function parseEpoch(url: URL): string | EventRequestError {
  const values = url.searchParams.getAll("epoch");
  if (url.searchParams.size !== values.length) return { message: "Only the epoch query parameter is supported." };
  if (values.length > 1) return { message: "The epoch query parameter must be provided once." };
  const epoch = values[0] ?? "";
  if (epoch.length > MAX_EPOCH_LENGTH || /[\u0000-\u001f\u007f]/.test(epoch)) return { message: "The epoch query parameter is invalid." };
  return epoch;
}

export function validateEventStreamRequest(request: Request, owner: string, name: string): EventRequestValidation {
  if (!isValidRepositorySegment(owner) || !isValidRepositorySegment(name)) {
    return invalid("A valid repository owner and name are required.");
  }

  const epoch = parseEpoch(new URL(request.url));
  if (typeof epoch !== "string") return { ok: false, error: epoch };

  const after = parseEventId(request.headers.get("last-event-id"));
  if (after === null) return invalid("Last-Event-ID must be a non-negative int64 decimal string.");
  if (after > BigInt(0) && epoch === "") return invalid("An epoch is required when Last-Event-ID is non-zero.");

  return { ok: true, value: { owner, name, repo: `${owner}/${name}`, epoch, after } };
}

export type UpstreamEvent = {
  id: string | number | bigint;
  repo?: string;
  actor?: string;
  action?: string;
  number?: string | number | bigint;
  created?: string | number | bigint;
  detail?: unknown;
};

function eventId(value: UpstreamEvent["id"]): string {
  if (typeof value === "number" && !Number.isSafeInteger(value)) {
    throw new Error("Upstream event id is outside the non-negative int64 range.");
  }
  const parsed = typeof value === "bigint" ? value : parseEventId(String(value));
  if (parsed === null || parsed < BigInt(0) || parsed > MAX_EVENT_ID) {
    throw new Error("Upstream event id is outside the non-negative int64 range.");
  }
  return parsed.toString();
}

/** Keep the upstream detail field out of every browser-visible event. */
export function projectPublicEvent(event: UpstreamEvent): PublicEvent {
  return {
    id: eventId(event.id),
    repo: String(event.repo ?? ""),
    actor: String(event.actor ?? ""),
    action: String(event.action ?? ""),
    number: String(event.number ?? "0"),
    created: String(event.created ?? "0"),
  };
}

export function encodeSseEvent(event: PublicEvent): string {
  return `event: ${SSE_EVENT_NAME}\nid: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`;
}

export function encodeHeartbeat(): string {
  return SSE_HEARTBEAT;
}

/** A small byte-aware queue for a future Subscribe adapter. */
export class BoundedEventQueue<T> {
  private readonly values: Array<{ value: T; bytes: number }> = [];
  private bytes = 0;

  get length(): number {
    return this.values.length;
  }

  get sizeBytes(): number {
    return this.bytes;
  }

  push(value: T, bytes: number): boolean {
    if (!Number.isSafeInteger(bytes) || bytes < 0) return false;
    if (this.values.length >= MAX_QUEUE_ITEMS || this.bytes + bytes > MAX_QUEUE_BYTES) return false;
    this.values.push({ value, bytes });
    this.bytes += bytes;
    return true;
  }

  shift(): T | undefined {
    const item = this.values.shift();
    if (!item) return undefined;
    this.bytes -= item.bytes;
    return item.value;
  }

  clear(): void {
    this.values.length = 0;
    this.bytes = 0;
  }
}
