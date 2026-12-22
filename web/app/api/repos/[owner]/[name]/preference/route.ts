/**
 * [INPUT]: 当前登录账号、仓库路径、同源 CSRF 校验及完整偏好或单项星标。
 * [OUTPUT]: PUT 替换全部偏好，PATCH 更新星标并保留当前关注与静音设置。
 * [POS]: 仓库个人偏好写入边界，身份和仓库访问权由上游复核。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { csrfFailure } from "@/lib/api/security";
import { objectBody } from "@/lib/api/validation";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, repoName, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function updatePreference(request: Request, context: { params: Promise<{ owner: string; name: string }> }) {
  const csrf = await csrfFailure(request);
  if (csrf) return csrf;
  const session = await requireSession(request);
  if (!isSession(session)) return session;

  const { owner, name } = await context.params;
  const repo = repoName(owner, name);
  if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path.");

  const starOnly = request.method === "PATCH";
  const fields = starOnly ? ["star"] : ["star", "watch", "mute"];
  const input = await objectBody(request, fields);
  if (input instanceof Response) return input;
  if (fields.some(field => typeof input[field] !== "boolean")) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Preference fields must be booleans.");
  }

  try {
    const client = requestClient(request);
    const id = request.headers.get("x-request-id") ?? undefined;
    const current = starOnly ? await client.getPreference(session.token, { repo }, id) : null;
    const preference = await client.setPreference(session.token, {
      repo: current?.repo ?? repo,
      star: input.star,
      watch: current ? current.watch === true : input.watch,
      mute: current ? current.mute === true : input.mute,
    }, id);
    return jsonSuccess(request, { preference: {
      star: preference.star === true,
      watch: preference.watch === true,
      mute: preference.mute === true,
    } });
  } catch (error) {
    return upstreamFailure(request, error);
  }
}

export { updatePreference as PUT, updatePreference as PATCH };
