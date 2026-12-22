/**
 * [INPUT]: 本人有效会话、同源 CSRF、来源平台与实例、只写 Token。
 * [OUTPUT]: 无令牌明文或密文的凭证列表、创建、轮换与删除结果。
 * [POS]: 独立个人凭证管理入口，仅支持第三方托管 Token。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { upstreamFailure } from "@/lib/api/opengit";
import { objectBody } from "@/lib/api/validation";
import { actor } from "@/lib/imports/access";
import { instances } from "@/lib/imports/instances";
import { sameInstance } from "@/lib/imports/source";
import { credentials, isId, randomId, removeCredential, saveCredential } from "@/lib/imports/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const tokenValue = (value: unknown): value is string => typeof value === "string" && /^[\x21-\x7e]{1,4096}$/.test(value);
async function handler(request: Request) {
  try {
    const viewer = await actor(request);
    if (viewer instanceof Response) return viewer;
    const { user } = viewer;
    const allowed = instances();
    const invalid = () => jsonFailure(request, 400, "BAD_REQUEST", "Invalid credential.");
    const conflict = () => jsonFailure(request, 409, "CONFLICT", "Credential conflict.");
    if (request.headers.has("idempotency-key")) return invalid();
    if (request.method === "POST") {
      const data = await objectBody(request, ["provider", "instance", "label", "token"]);
      if (data instanceof Response) return data;
      const { provider, instance, label, token } = data;
      const site = allowed.find(site => site.provider === provider && site.instance === instance);
      if (!site || typeof label !== "string" || label !== label.trim() ||
        !label || label.length > 64 || /[\x00-\x1f\x7f]/.test(label) || !tokenValue(token) || token === label) return invalid();
      if (!saveCredential(user, { id: randomId(), ...site, label, version: 0 }, token)) return conflict();
    } else if (request.method === "PATCH") {
      const data = await objectBody(request, ["id", "version", "token", "remove"]);
      if (data instanceof Response) return data;
      const { id, version, token, remove } = data;
      if (!isId(id) || typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) return invalid();
      const row = credentials(user).find(c => c.id === id);
      if (!row) return jsonFailure(request, 404, "NOT_FOUND", "Credential unavailable.");
      if (version !== row.version) return conflict();
      if (remove === true && token === undefined) {
        if (!removeCredential(user, id, version)) return conflict();
      } else {
        if (remove !== undefined || !tokenValue(token) || token === row.label || !allowed.some(site => sameInstance(site, row))) return invalid();
        if (!saveCredential(user, row, token)) return conflict();
      }
    }
    return jsonSuccess(request, { credentials: credentials(user), instances: allowed }, request.method === "POST" ? 201 : 200);
  } catch (error) { return upstreamFailure(request, error); }
}
export { handler as GET, handler as POST, handler as PATCH };
