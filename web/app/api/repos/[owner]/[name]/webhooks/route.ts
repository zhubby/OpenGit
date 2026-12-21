/**
 * [INPUT]: 已登录用户、仓库路径和带 CSRF 的订阅变更。
 * [OUTPUT]: 仅公开订阅字段和最近投递状态，错误统一脱敏。
 * [POS]: 四个固定 Webhook RPC 的同源入口，每次由上游核验仓库管理员身份。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, repoName, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure } from "@/lib/api/security";
import { objectBody } from "@/lib/api/validation";
import { projectWebhook } from "@/lib/webhooks/contracts";
import { validEvents, validKey, validSecret, validTarget } from "@/lib/webhooks/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ owner: string; name: string }> };
const keyFields = ["id", "version"];
const inputFields = ["url", "events", "active", "secret"];

async function handle(request: Request, context: Context) {
  const invalid = () => jsonFailure(request, 400, "BAD_REQUEST", "Invalid webhook request.");
  const { method } = request;
  const reading = method === "GET" || method === "HEAD";
  if (!reading) {
    const csrf = await csrfFailure(request);
    if (csrf) return csrf;
  }
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const { owner, name } = await context.params;
  const repo = repoName(owner, name);
  if (!repo || new URL(request.url).search || request.headers.has("idempotency-key")) return invalid();
  const requestId = request.headers.get("x-request-id") ?? undefined;
  try {
    const client = requestClient(request);
    if (reading) {
      const { webhooks } = await client.listWebhooks(session.token, { repo }, requestId);
      if (!Array.isArray(webhooks)) throw new Error("Invalid webhook list.");
      return jsonSuccess(request, { webhooks: webhooks.map(projectWebhook) });
    }
    const fields = method === "DELETE" ? keyFields : method === "POST" ? inputFields : [...keyFields, ...inputFields];
    const body = await objectBody(request, fields, 16384);
    if (body instanceof Response) return body;
    if (method !== "POST" && !validKey(body)) return invalid();
    if (method === "DELETE") {
      await client.deleteWebhook(session.token, { repo, id: body.id, version: body.version }, requestId);
      return jsonSuccess(request, { deleted: true });
    }
    const editing = method === "PATCH";
    const secret = editing && body.secret === undefined ? "" : body.secret;
    if (!validTarget(body.url) || !validEvents(body.events) || typeof body.active !== "boolean" || !validSecret(secret, editing)) {
      return invalid();
    }
    const input = { repo, url: body.url, active: body.active, events: body.events, secret };
    const result = editing
      ? await client.updateWebhook(session.token, { ...input, id: body.id, version: body.version }, requestId)
      : await client.createWebhook(session.token, input, requestId);
    return jsonSuccess(request, { webhook: projectWebhook(result) }, editing ? 200 : 201);
  } catch (error) {
    return upstreamFailure(request, error);
  }
}

export { handle as GET, handle as POST, handle as PATCH, handle as DELETE };
