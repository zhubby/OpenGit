/**
 * [INPUT]: 真实会话、仓库路径、epoch、Last-Event-ID 和上游订阅状态。
 * [OUTPUT]: 脱敏 SSE、可区分的恢复/撤权控制帧与经上游代次核验的开流前错误。
 * [POS]: 仓库事件边界，按会话、账号和实例限额，发送事件或心跳前只读复核会话。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { jsonFailure } from "@/lib/api/errors";
import { activeSession, currentSession } from "@/lib/auth/session";
import { BoundedEventQueue, encodeHeartbeat, encodeSseEvent, projectPublicEvent, validateEventStreamRequest } from "@/lib/events";
import { projectRepository, upstreamFailure } from "@/lib/api/opengit";
import { deleteEventCursorsForRepository, recordIssuedEvent, touchEventCursor, validateEventCursor } from "@/lib/events/cursor-store";
import { registerSessionStream } from "@/lib/events/stream-registry";
import { OpenGitConfigError, OpenGitGrpcError, openGitClient } from "@/lib/opengit/grpc";
import * as grpc from "@grpc/grpc-js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

let activeStreams = 0;
const MAX_STREAMS = 2;
const activeSessions = new Set<string>();
const activeLogins = new Set<string>();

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
        repo: validation.value.repo,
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

  if (activeStreams >= MAX_STREAMS || activeSessions.has(session.id) || activeLogins.has(session.login)) {
    const response = jsonFailure(request, 429, "UPSTREAM_UNAVAILABLE", "The live event stream limit has been reached.", true);
    response.headers.set("retry-after", "15");
    return response;
  }

  const after = validation.value.after.toString(10);
  const requestId = request.headers.get("x-request-id") ?? undefined;
  let source: grpc.ClientReadableStream<Record<string, unknown>> | undefined;
  try {
    activeStreams += 1;
    activeSessions.add(session.id);
    activeLogins.add(session.login);
    source = openGitClient().subscribe(session.token, {
      repo: validation.value.repo,
      after,
      limit: "200",
      epoch: validation.value.epoch,
    }, requestId) as unknown as grpc.ClientReadableStream<Record<string, unknown>>;
  } catch (error) {
    activeStreams = Math.max(0, activeStreams - 1);
    activeSessions.delete(session.id);
    activeLogins.delete(session.login);
    if (error instanceof OpenGitConfigError) return jsonFailure(request, 503, "CONFIG_MISSING", "OpenGit upstream is not configured.", true);
    if (error instanceof OpenGitGrpcError) return jsonFailure(request, 502, "UPSTREAM_UNAVAILABLE", "OpenGit request failed.", true);
    return jsonFailure(request, 502, "UPSTREAM_UNAVAILABLE", "OpenGit request failed.", true);
  }

  const encoder = new TextEncoder();
  const queue = new BoundedEventQueue<Uint8Array>();
  let released = false;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let unregisterStream: (() => void) | undefined;
  let cancelStream: (() => void) | undefined;
  const release = () => {
    if (released) return;
    released = true;
    if (heartbeat) clearInterval(heartbeat);
    activeStreams = Math.max(0, activeStreams - 1);
    activeSessions.delete(session.id);
    activeLogins.delete(session.login);
    unregisterStream?.();
    unregisterStream = undefined;
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        release();
        try { controller.close(); } catch { /* already closed */ }
      };
      cancelStream = () => {
        source?.cancel();
        close();
      };
      unregisterStream = registerSessionStream(session.id, session.login, cancelStream);
      const expireSession = () => {
        if (closed) return true;
        try {
          if (activeSession(session)) return false;
        } catch {
          // 会话库短时故障允许重新连接，不向客户端报告登录已过期。
          cancelStream?.();
          return true;
        }
        try { controller.enqueue(encoder.encode(controlFrame("session_expired", { retryable: false }))); } catch { /* 已取消。 */ }
        source?.cancel();
        close();
        return true;
      };
      const write = (value: string) => {
        if (closed) return;
        const bytes = encoder.encode(value);
        try {
          if ((controller.desiredSize ?? 0) > 0 && queue.length === 0) {
            controller.enqueue(bytes);
            return;
          }
          if (!queue.push(bytes, bytes.byteLength)) {
            try { controller.enqueue(encoder.encode(controlFrame("resync_required", { retryable: false }))); } catch { /* already closed */ }
            source?.cancel();
            close();
          }
        } catch {
          source?.cancel();
          close();
        }
      };
      // 立即发送注释，使浏览器能确认空闲流已建立，无须等待首条事件。
      write(encodeHeartbeat());
      heartbeat = setInterval(() => {
        if (expireSession()) return;
        touchEventCursor({
          sessionId: session.id,
          login: session.login,
          repoId: repositoryId,
          epoch: validation.value.epoch,
          sessionExpiresAt: session.expiresAt,
        });
        write(encodeHeartbeat());
      }, 15_000);
      source?.on("data", (event) => {
        if (expireSession()) return;
        try {
          const projected = projectPublicEvent(event);
          const eventEpoch = typeof event.epoch === "string" ? event.epoch : validation.value.epoch;
          if (validation.value.epoch !== "" && eventEpoch !== validation.value.epoch) {
            try { controller.enqueue(encoder.encode(controlFrame("resync_required", { retryable: false }))); } catch { /* already closed */ }
            source?.cancel();
            close();
            return;
          }
          recordIssuedEvent({
            sessionId: session.id,
            login: session.login,
            repoId: repositoryId,
            epoch: eventEpoch,
            sessionExpiresAt: session.expiresAt,
          }, projected.id);
          write(encodeSseEvent(projected));
        }
        catch { source?.cancel(); close(); }
      });
      source?.on("end", close);
      source?.on("error", (error: grpc.ServiceError) => {
        if (closed) return;
        const terminal = error.code === grpc.status.PERMISSION_DENIED || error.code === grpc.status.NOT_FOUND;
        const expired = error.code === grpc.status.UNAUTHENTICATED;
        const resync = error.code === grpc.status.OUT_OF_RANGE;
        if (terminal || resync) deleteEventCursorsForRepository(session.id, session.login, repositoryId);
        const name = terminal ? "access_revoked" : expired ? "session_expired" : resync ? "resync_required" : "live_unavailable";
        try { controller.enqueue(encoder.encode(controlFrame(name, { retryable: !terminal && !expired && !resync }))); } catch { /* already closed */ }
        source?.cancel();
        close();
      });
      request.signal.addEventListener("abort", () => cancelStream?.(), { once: true });
      if (request.signal.aborted) cancelStream();
    },
    pull(controller) {
      // Flush queued frames only when the browser has made room. The queue is
      // bounded so a stalled tab cannot retain an unbounded upstream stream.
      while ((controller.desiredSize ?? 0) > 0) {
        const value = queue.shift();
        if (!value) break;
        controller.enqueue(value);
      }
    },
    cancel() { cancelStream?.(); },
  });
  return new Response(body, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "private, no-store, no-transform",
      "connection": "keep-alive",
      "x-accel-buffering": "no",
      "x-content-type-options": "nosniff",
      ...(requestId ? { "x-request-id": requestId } : {}),
    },
  });
}
