/**
 * [INPUT]: Authenticated owner/name repository path and three preference booleans.
 * [OUTPUT]: The persisted star, watch and mute preference projection.
 * [POS]: Explicit repository preference mutation boundary.
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { csrfFailure, readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, repoName, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type PreferenceInput = {
  star: boolean;
  watch: boolean;
  mute: boolean;
};

export async function PUT(
  request: Request,
  context: { params: Promise<{ owner: string; name: string }> },
) {
  const csrf = await csrfFailure(request);
  if (csrf) return csrf;

  const session = await requireSession(request);
  if (!isSession(session)) return session;

  const { owner, name } = await context.params;
  const repo = repoName(owner, name);
  if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path.");

  let body: unknown;
  try { body = await readJsonBody(request); }
  catch (error) { if (error instanceof RequestBodyTooLargeError) return jsonFailure(request, 413, "BAD_REQUEST", error.message); return jsonFailure(request, 400, "BAD_REQUEST", "The request body must be JSON."); }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Star, watch and mute are required.");
  }
  const keys = Object.keys(body).sort();
  if (keys.join(",") !== "mute,star,watch") {
    return jsonFailure(request, 400, "BAD_REQUEST", "Star, watch and mute are required.");
  }
  const input = body as Record<string, unknown>;
  if (typeof input.star !== "boolean" || typeof input.watch !== "boolean" || typeof input.mute !== "boolean") {
    return jsonFailure(request, 400, "BAD_REQUEST", "Star, watch and mute must be booleans.");
  }

  try {
    const preference = await requestClient(request).setPreference(
      session.token,
      { repo, star: input.star, watch: input.watch, mute: input.mute } satisfies PreferenceInput & { repo: string },
      request.headers.get("x-request-id") ?? undefined,
    );
    return jsonSuccess(request, {
      preference: {
        star: preference.star === true,
        watch: preference.watch === true,
        mute: preference.mute === true,
      },
    });
  } catch (error) {
    return upstreamFailure(request, error);
  }
}
