/**
 * [INPUT]: Anonymous health request.
 * [OUTPUT]: Sanitized readiness and compatibility projection.
 * [POS]: Anonymous BFF health endpoint.
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonSuccess } from "@/lib/api/errors";
import { requestClient, upstreamFailure } from "@/lib/api/opengit";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  try {
    const health = await requestClient(request).health(request.headers.get("x-request-id") ?? undefined);
    const expected = process.env.OPENGIT_COMPATIBLE_VERSION?.trim();
    return jsonSuccess(request, { ready: Boolean(health.ready), compatible: !expected || String(health.version ?? "") === expected });
  } catch (error) { return upstreamFailure(request, error); }
}
