/**
 * [INPUT]: 真实会话、仓库路径、epoch、Last-Event-ID、动态开流限额和上游订阅容量标记。
 * [OUTPUT]: 脱敏 SSE、可区分的恢复/撤权控制帧与经上游代次核验的开流前错误。
 * [POS]: 仓库事件边界，分别限制共享订阅和各标签的缓冲队列，发送事件或心跳前只读复核会话。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { jsonFailure } from "@/lib/api/errors";
import { activeSession, currentSession } from "@/lib/auth/session";
import { BoundedEventQueue, encodeHeartbeat, encodeSseEvent, SSE_RESPONSE_HEADERS, validateEventStreamRequest, type PublicEvent } from "@/lib/events";
import { projectRepository, upstreamFailure } from "@/lib/api/opengit";
import { deleteEventCursorsForRepository, recordIssuedEvent, touchEventCursor, validateEventCursor } from "@/lib/events/cursor-store";
import { defaultSystemSettings } from "@/lib/admin/settings";
import { eventStreamLimits, joinSubscription, type EventStreamLimits } from "@/lib/events/subscriptions";
import { registerSessionStream } from "@/lib/events/stream-registry";
import { OpenGitGrpcError, openGitClient } from "@/lib/opengit/grpc";
import * as grpc from "@grpc/grpc-js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function controlFrame(name: string, data: Record<string, unknown>): string {
  return `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ owner: string; name: string }> },
) {
  const { owner, name } = await context.params;
  const validation = validateEventStreamRequest(request, owner, name);
  if (!validation.ok) return jsonFailure(request, 400, "BAD_REQUEST", validation.error.message);

  const session = await currentSession();
  if (!session) return jsonFailure(request, 401, "UNAUTHORIZED", "A valid session is required.");

  let repositoryId: string;
  try {
    const repository = projectRepository(await openGitClient().getRepository(
      session.token,
      { repo: validation.value.repo },
      request.headers.get("x-request-id") ?? undefined,
    ));
    repositoryId = repository.id;
    if (!/^[0-9a-f]{32}$/.test(repositoryId)) {
      return jsonFailure(request, 502, "UPSTREAM_UNAVAILABLE", "OpenGit request failed.", true);
    }
  } catch (error) {
    return upstreamFailure(request, error);
  }

  const hasCursor = validation.value.after > BigInt(0) || validation.value.epoch !== "";
  if (hasCursor) {
    const cursor = validateEventCursor({
      sessionId: session.id,
      login: session.login,
      repoId: repositoryId,
      epoch: validation.value.epoch,
      sessionExpiresAt: session.expiresAt,
    }, validation.value.after);
    if (!cursor.ok) {
      return jsonFailure(request, 409, "CONFLICT", "Event history must be resynchronized.", false, true);
    }
    // Subscribe 的错误异步到达，先用有界历史查询核对当前代次，避免旧 epoch 已知失效时先发送 200。
    try {
      const current = await openGitClient().listEvents(session.token, {
        repo: repositoryId,
        after: validation.value.after.toString(10),
        limit: "1",
        epoch: validation.value.epoch,
      }, request.headers.get("x-request-id") ?? undefined);
      if (current.epoch !== validation.value.epoch) {
        deleteEventCursorsForRepository(session.id, session.login, repositoryId);
        return jsonFailure(request, 409, "CONFLICT", "Event history must be resynchronized.", false, true);
      }
    } catch (error) {
      if (error instanceof OpenGitGrpcError && error.code === grpc.status.OUT_OF_RANGE) {
        deleteEventCursorsForRepository(session.id, session.login, repositoryId);
      }
      return upstreamFailure(request, error);
    }
  }

  const requestId = request.headers.get("x-request-id") ?? undefined;
  let limits: EventStreamLimits;
  try {
    limits = eventStreamLimits(await openGitClient().getEventStreamLimits(session.token, requestId));
  } catch (error) {
    // 滚动升级时旧 Core 没有此 RPC。鉴权或其他故障仍按原错误返回。
    if (!(error instanceof OpenGitGrpcError && error.code === grpc.status.UNIMPLEMENTED)) return upstreamFailure(request, error);
    limits = defaultSystemSettings();
  }
  const epoch = validation.value.epoch;
  const after = validation.value.after.toString();
  const cursor = { sessionId: session.id, login: session.login, repoId: repositoryId, epoch, sessionExpiresAt: session.expiresAt };
  const encoder = new TextEncoder();
  const queue = new BoundedEventQueue<Uint8Array>();
  let controller: ReadableStreamDefaultController<Uint8Array>;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let unregister: (() => void) | undefined;
  let leave: (() => void) | undefined;
  let closed = false;

  const close = () => {
    if (closed) return;
    closed = true;
    if (heartbeat) clearInterval(heartbeat);
    request.signal.removeEventListener("abort", close);
    unregister?.();
    leave?.();
    queue.clear();
    try { controller.close(); } catch { /* 浏览器已取消。 */ }
  };
  const terminate = (name: string, data: Record<string, unknown> = { retryable: false }) => {
    if (closed) return;
    try { controller.enqueue(encoder.encode(controlFrame(name, data))); } catch { /* 浏览器已取消。 */ }
    close();
  };
  const authorized = () => {
    if (closed) return false;
    try {
      if (activeSession(session)) return true;
      terminate("session_expired");
    } catch {
      // 会话库短时故障允许重连，不向客户端报告登录已过期。
      close();
    }
    return false;
  };
  const write = (value: string) => {
    const bytes = encoder.encode(value);
    try {
      if ((controller.desiredSize ?? 0) > 0 && queue.length === 0) controller.enqueue(bytes);
      else if (!queue.push(bytes, bytes.byteLength)) terminate("resync_required");
    } catch { close(); }
  };
  const data = (event: PublicEvent, eventEpoch: string) => {
    if (!authorized()) return;
    if (epoch && eventEpoch !== epoch) return terminate("resync_required");
    try {
      recordIssuedEvent({ ...cursor, epoch: eventEpoch }, event.id);
      write(encodeSseEvent(event));
    } catch { close(); }
  };
  const end = (error?: grpc.ServiceError) => {
    if (closed || !error) return close();
    const terminal = error.code === grpc.status.PERMISSION_DENIED || error.code === grpc.status.NOT_FOUND;
    const resync = error.code === grpc.status.OUT_OF_RANGE;
    if (terminal || resync) {
      try { deleteEventCursorsForRepository(session.id, session.login, repositoryId); }
      catch { /* 游标库故障不能阻止发送终止帧。 */ }
      terminate(terminal ? "access_revoked" : "resync_required");
      return;
    }
    if (error.code === grpc.status.UNAUTHENTICATED) return terminate("session_expired");
    const capacity = error.code === grpc.status.RESOURCE_EXHAUSTED &&
      error.metadata.get("x-opengit-stream-limit")[0] === "capacity";
    terminate("live_unavailable", { retryable: true, ...(capacity ? { reason: "capacity", retrySeconds: limits.retrySeconds } : {}) });
  };

  // 校验和加入订阅之间不再等待异步操作，避免在挂接读者时错过事件。
  try {
    leave = joinSubscription({ sessionId: session.id, repoId: repositoryId, epoch, after }, limits, () =>
      openGitClient().subscribe(session.token, { repo: repositoryId, after, limit: "200", epoch }, requestId),
    { data, end });
  } catch (error) {
    return upstreamFailure(request, error);
  }
  if (!leave) {
    const response = jsonFailure(request, 429, "UPSTREAM_UNAVAILABLE", "The live event stream limit has been reached.", true);
    response.headers.set("retry-after", String(limits.retrySeconds));
    response.headers.set("x-opengit-stream-limit", "capacity");
    return response;
  }
  const body = new ReadableStream<Uint8Array>({
    start(target) {
      controller = target;
      unregister = registerSessionStream(session.id, session.login, close);
      request.signal.addEventListener("abort", close, { once: true });
      if (request.signal.aborted) return close();
      if (!authorized()) return;
      heartbeat = setInterval(() => {
        if (!authorized()) return;
        try {
          touchEventCursor(cursor);
          write(encodeHeartbeat());
        } catch { close(); }
      }, 15_000);
      write(encodeHeartbeat());
    },
    pull() {
      while (!closed && (controller.desiredSize ?? 0) > 0) {
        const value = queue.shift();
        if (!value) break;
        controller.enqueue(value);
      }
    },
    cancel: close,
  });
  return new Response(body, {
    headers: {
      ...SSE_RESPONSE_HEADERS,
      "connection": "keep-alive",
      ...(requestId ? { "x-request-id": requestId } : {}),
    },
  });
}
