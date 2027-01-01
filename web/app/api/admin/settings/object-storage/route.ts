/**
 * [INPUT]: 实时管理员会话、同源 CSRF 证明、设置版本和可选的 S3 凭据。
 * [OUTPUT]: 仅返回脱敏目标与状态，或一次测试已成功的确认。
 * [POS]: 仅通过 Core 测试、启用或停用附件对象存储。测试不会保存设置。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { requireAdministrator } from "@/lib/admin/api";
import { objectStorageFields, objectStoragePatch, projectObjectStorage } from "@/lib/admin/object-storage";
import { jsonFailure, jsonSuccess, requestId } from "@/lib/api/errors";
import { isSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure } from "@/lib/api/security";
import { objectBody } from "@/lib/api/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handle(request: Request) {
  const session = await requireAdministrator(request);
  if (!isSession(session)) return session;
  const invalid = () => jsonFailure(request, 400, "BAD_REQUEST", "Invalid object storage settings.");
  if (new URL(request.url).search || request.headers.has("idempotency-key")) return invalid();
  try {
    const id = requestId(request);
    if (request.method === "GET") {
      return jsonSuccess(request, projectObjectStorage(await requestClient(request).getObjectStorageSettings(session.token, id)));
    }
    const failure = await csrfFailure(request);
    if (failure) return failure;
    const body = await objectBody(request, objectStorageFields);
    if (body instanceof Response) return body;
    const patch = objectStoragePatch(body);
    if (!patch) return invalid();
    if (request.method === "POST") {
      if (!patch.enabled) return invalid();
      await requestClient(request).testObjectStorage(session.token, patch, id);
      return jsonSuccess(request, { tested: true });
    }
    return jsonSuccess(request, projectObjectStorage(await requestClient(request).updateObjectStorageSettings(session.token, patch, id)));
  } catch (error) { return upstreamFailure(request, error); }
}

export { handle as GET, handle as PATCH, handle as POST };
