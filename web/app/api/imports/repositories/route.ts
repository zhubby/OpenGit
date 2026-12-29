/**
 * [INPUT]: 当前会话和本人已保存的第三方凭证 ID。
 * [OUTPUT]: 由对应平台 API 返回的可读仓库摘要与默认分支。
 * [POS]: 导入向导先核对实例授权，不把第三方令牌暴露给浏览器。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { upstreamFailure } from "@/lib/api/opengit";
import { authorize } from "@/lib/imports/access";
import { currentSession } from "@/lib/auth/session";
import { credentials, isId, sourceToken } from "@/lib/imports/storage";
import { instanceAllowed } from "@/lib/imports/instances";
import { listSourceRepositories } from "@/lib/imports/repositories";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    if (new URL(request.url).searchParams.size !== 1) return jsonFailure(request, 400, "BAD_REQUEST", "A credential is required.");
    const session = await currentSession();
    if (!session) return jsonFailure(request, 401, "UNAUTHORIZED", "Sign in required.");
    const access = await authorize(session);
    const url = new URL(request.url);
    if (url.searchParams.size !== 1 || !isId(url.searchParams.get("credentialId"))) return jsonFailure(request, 400, "BAD_REQUEST", "A credential is required.");
    const credential = credentials(access.user).find(row => row.id === url.searchParams.get("credentialId"));
    if (!credential) return jsonFailure(request, 404, "NOT_FOUND", "Credential unavailable.");
    if (!instanceAllowed(credential)) return jsonFailure(request, 400, "IMPORT_HTTP_DISABLED", "HTTP instance not enabled.");
    const token = sourceToken(access.user, credential.id, credential);
    const repositories = await listSourceRepositories(credential, token);
    return jsonSuccess(request, { repositories });
  } catch (error) {
    return upstreamFailure(request, error);
  }
}
