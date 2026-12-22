/**
 * [INPUT]: 本人会话、同源 CSRF、密钥 ID 和 Web 可编辑范围内的到期时间。
 * [OUTPUT]: 脱敏的期限变更结果或删除后的 204 空响应。
 * [POS]: 个人 SSH 密钥 BFF，仅调用 SetSshKeyExpiry 和 DeleteSshKey。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { projectSshKey, validSshKeyId } from "@/lib/account/ssh-keys";
import { maxSshExpiry } from "@/lib/account/ssh-key-validation";
import { jsonFailure, jsonSuccess, noContent, requestId } from "@/lib/api/errors";
import { isSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { objectBody } from "@/lib/api/validation";
import { sshKeySession } from "../access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

async function handle(request: Request, context: Context) {
  const session = await sshKeySession(request);
  if (!isSession(session)) return session;
  const { id } = await context.params;
  if (!validSshKeyId(id)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid SSH key ID.");
  try {
    if (request.method === "DELETE") {
      const body = await objectBody(request, [], 512);
      if (body instanceof Response) return body;
      await requestClient(request).deleteSshKey(session.token, { id }, requestId(request));
      return noContent(request);
    }
    const body = await objectBody(request, ["expires"], 512);
    if (body instanceof Response) return body;
    const { expires } = body;
    if (typeof expires !== "number" || !Number.isSafeInteger(expires) ||
      (expires !== 0 && (expires <= Date.now() / 1000 || expires > maxSshExpiry))) {
      return jsonFailure(request, 400, "BAD_REQUEST", "Invalid SSH key expiry.");
    }
    const input = { id, expires: String(expires) };
    const result = await requestClient(request).setSshKeyExpiry(session.token, input, requestId(request));
    return jsonSuccess(request, { key: projectSshKey(result) });
  } catch (error) { return upstreamFailure(request, error); }
}

export { handle as PATCH, handle as DELETE };
