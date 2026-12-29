/**
 * [INPUT]: 本人有效会话、同源 CSRF、来源平台与实例、只写 Token。
 * [OUTPUT]: 无令牌明文或密文的凭证列表、创建与删除结果。
 * [POS]: 独立个人凭证管理入口，复用表单校验并检查 HTTP 实例授权。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { upstreamFailure } from "@/lib/api/opengit";
import { objectBody } from "@/lib/api/validation";
import { actor } from "@/lib/imports/access";
import { instanceAllowed, instances } from "@/lib/imports/instances";
import { credentialErrors, instanceRoot, providers, type Provider } from "@/lib/imports/source";
import { credentials, isId, randomId, removeCredential, saveCredential } from "@/lib/imports/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handler(request: Request) {
  try {
    const viewer = await actor(request);
    if (viewer instanceof Response) return viewer;
    const { user } = viewer;
    const existing = credentials(user);
    const invalid = () => jsonFailure(request, 400, "BAD_REQUEST", "Invalid credential.");
    const conflict = () => jsonFailure(request, 409, "CONFLICT", "Credential conflict.");
    if (request.headers.has("idempotency-key")) return invalid();
    if (request.method === "POST") {
      const data = await objectBody(request, ["provider", "instance", "label", "token"]);
      if (data instanceof Response) return data;
      const { provider, instance, label, token } = data;
      if (!providers.includes(provider as Provider) || typeof instance !== "string" ||
          typeof label !== "string" || typeof token !== "string") return invalid();
      const normalized = instanceRoot(instance, provider as Provider);
      if (!normalized) return invalid();
      const site = { provider: provider as Provider, instance: normalized };
      if (!instanceAllowed(site)) return jsonFailure(request, 400, "IMPORT_HTTP_DISABLED", "HTTP instance not enabled.");
      const errors = credentialErrors({ ...site, label, token }, existing);
      if (errors.instance || errors.token || errors.label === "label_invalid") return invalid();
      if (errors.label || existing.length >= 64) return conflict();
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
      } else return invalid();
    }
    const rows = credentials(user);
    return jsonSuccess(request, { credentials: rows, instances: instances(rows) }, request.method === "POST" ? 201 : 200);
  } catch (error) { return upstreamFailure(request, error); }
}
export { handler as GET, handler as POST, handler as PATCH };
