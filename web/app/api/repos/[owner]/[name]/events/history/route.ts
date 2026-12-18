/**
 * [INPUT]: Authenticated repository event snapshot query with decimal cursor.
 * [OUTPUT]: Redacted event history and the upstream epoch/cursor metadata.
 * [POS]: Polling and SSE recovery BFF endpoint.
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { currentSession } from "@/lib/auth/session";
import { projectEvent, projectRepository, repoName, requestClient, upstreamFailure, strictNonNegativeInt } from "@/lib/api/opengit";
import { recordIssuedEvent, validateEventCursor } from "@/lib/events/cursor-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ owner: string; name: string }> },
) {
  const session = await currentSession();
  if (!session) return jsonFailure(request, 401, "UNAUTHORIZED", "A valid session is required.");
  const { owner, name } = await context.params;
  const repo = repoName(owner, name);
  if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path.");

  const url = new URL(request.url);
  const allowed = new Set(["after", "limit", "epoch"]);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key)) return jsonFailure(request, 400, "BAD_REQUEST", "Unknown query parameter.");
  }
  const afterRaw = url.searchParams.get("after");
  const after = afterRaw === null ? "0" : strictNonNegativeInt(afterRaw);
  if (after === null) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid after cursor.");
  const limit = url.searchParams.get("limit") ?? "200";
  let limitValue: bigint;
  try {
    limitValue = BigInt(limit);
  } catch {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid limit.");
  }
  if (!/^\d+$/.test(limit) || limit === "0" || limitValue < BigInt(1) || limitValue > BigInt(200)) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid limit.");
  }
  const epoch = url.searchParams.get("epoch") ?? "";
  if (epoch.length > 256 || /[\u0000-\u001f\u007f]/.test(epoch)) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid epoch.");
  }
  const client = requestClient(request);
  let repositoryId: string;
  try {
    const repository = projectRepository(await client.getRepository(
      session.token,
      { repo },
      request.headers.get("x-request-id") ?? undefined,
    ));
    repositoryId = repository.id;
    if (!/^[0-9a-f]{32}$/.test(repositoryId)) {
      return jsonFailure(request, 502, "UPSTREAM_UNAVAILABLE", "OpenGit request failed.", true);
    }
  } catch (error) {
    return upstreamFailure(request, error);
  }
  const hasCursor = after !== "0" || epoch !== "";
  if (hasCursor) {
    const cursor = validateEventCursor({
      sessionId: session.id,
      login: session.login,
      repoId: repositoryId,
      epoch,
      sessionExpiresAt: session.expiresAt,
    }, BigInt(after));
    if (!cursor.ok) {
      return jsonFailure(request, 409, "CONFLICT", "Event history must be resynchronized.", false, true);
    }
  }
  try {
    const result = await client.listEvents(
      session.token,
      { repo, after, limit, epoch },
      request.headers.get("x-request-id") ?? undefined,
    );
    const events = Array.isArray(result.events) ? result.events.map(projectEvent) : [];
    const responseEpoch = typeof result.epoch === "string" ? result.epoch : epoch;
    if (epoch !== "" && responseEpoch !== epoch) {
      return jsonFailure(request, 409, "CONFLICT", "Event history must be resynchronized.", false, true);
    }
    const cursorEpoch = responseEpoch;
    if (events.length) {
      for (const event of events) {
        recordIssuedEvent({
          sessionId: session.id,
          login: session.login,
          repoId: repositoryId,
          epoch: cursorEpoch,
          sessionExpiresAt: session.expiresAt,
        }, event.id);
      }
    } else if (!hasCursor) {
      recordIssuedEvent({
        sessionId: session.id,
        login: session.login,
        repoId: repositoryId,
        epoch: cursorEpoch,
        sessionExpiresAt: session.expiresAt,
      }, "0");
    }
    const nextAfter = events.length ? events[events.length - 1].id : after;
    return jsonSuccess(request, { events }, 200, { epoch: responseEpoch, ...(events.length ? { nextAfter } : {}) });
  } catch (error) {
    return upstreamFailure(request, error);
  }
}
