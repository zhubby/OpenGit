/**
 * [INPUT]: 同源管理员会话、待轮换的服务令牌 ID 和有效期，或预备步骤返回的签名回执。
 * [OUTPUT]: 预备时一次性返回新令牌与 Base64 回执，确认成功仅返回 204。
 * [POS]: 服务令牌轮换 BFF，按 ServiceTokenRotation 协议提交回执，签名和所有权由 Core 复核。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { object } from "@/lib/access/validation";
import { requireAdministrator } from "@/lib/admin/api";
import { jsonFailure, jsonSuccess, noContent, requestId } from "@/lib/api/errors";
import { isSession, requestClient, strictNonNegativeInt, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure } from "@/lib/api/security";
import { objectBody } from "@/lib/api/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function tokenId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
}

function seconds(value: unknown): value is string {
  return typeof value === "string" && value.length <= 19 && strictNonNegativeInt(value) !== null;
}

function rotationFields(value: unknown) {
  const receipt = object(value, ["previousId", "id", "expires", "confirmBefore", "digest", "proof"]);
  if (!receipt) return null;
  const { previousId, id, expires, confirmBefore, digest, proof } = receipt;
  if (!tokenId(previousId) || !tokenId(id) || !seconds(expires) || !seconds(confirmBefore)
    || typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) return null;
  return { previousId, id, expires, confirmBefore, digest, proof };
}

export async function POST(request: Request) {
  const denied = await csrfFailure(request);
  if (denied) return denied;
  const session = await requireAdministrator(request);
  if (!isSession(session)) return session;
  const invalid = () => jsonFailure(request, 400, "BAD_REQUEST", "Invalid service token operation.");
  if (new URL(request.url).search || request.headers.has("idempotency-key")) return invalid();
  const body = await objectBody(request, ["action", "id", "ttl", "rotation"], 16384);
  if (body instanceof Response) return body;

  try {
    const client = requestClient(request);
    if (body.action === "prepare") {
      const { id, ttl } = body;
      if ("rotation" in body || !tokenId(id) || !seconds(ttl)) return invalid();
      const result = await client.prepareServiceTokenRotation(session.token, { id, ttl }, requestId(request));
      const rotation = rotationFields(result.rotation);
      if (!rotation || rotation.previousId !== id || rotation.id !== result.id || rotation.expires !== result.expires
        || !Buffer.isBuffer(rotation.proof) || rotation.proof.length !== 32
        || typeof result.token !== "string" || !result.token) {
        return jsonFailure(request, 502, "UPSTREAM_UNAVAILABLE", "Invalid service token response.");
      }
      return jsonSuccess(request, {
        token: result.token, id: rotation.id, expires: rotation.expires,
        rotation: { ...rotation, proof: rotation.proof.toString("base64") },
      });
    }
    if (body.action !== "rotate" || "id" in body || "ttl" in body) return invalid();
    const rotation = rotationFields(body.rotation);
    if (!rotation || typeof rotation.proof !== "string" || rotation.proof.length !== 44) return invalid();
    const proof = Buffer.from(rotation.proof, "base64");
    if (proof.length !== 32 || proof.toString("base64") !== rotation.proof) return invalid();
    // RotateServiceToken 的参数本身就是回执，不能再包一层 rotation。
    await client.rotateServiceToken(session.token, { ...rotation, proof }, requestId(request));
    return noContent(request);
  } catch (error) { return upstreamFailure(request, error); }
}
