/**
 * [INPUT]: 管理员会话、用户目录分页或单项账号操作及 CSRF 证明。
 * [OUTPUT]: 含账号邮箱的用户摘要或写入结果，撤销失效会话并在删号后清理当前实例的第三方凭证、导入任务及通知。
 * [POS]: 每次请求重新核验实例管理员身份，禁止自行改权、禁用或删除。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { accountEmail } from "@/lib/account/email";
import { requireAdministrator } from "@/lib/admin/api";
import { loadAdminUsers, projectAdminUser, userQuery } from "@/lib/admin/users";
import { jsonFailure, jsonSuccess, noContent, requestId } from "@/lib/api/errors";
import { isSession, pathPart, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure } from "@/lib/api/security";
import { revokeLoginSessions } from "@/lib/auth/session";
import { objectBody, stringField } from "@/lib/api/validation";
import { account, removeAccountImports } from "@/lib/imports/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await requireAdministrator(request);
  if (!isSession(session)) return session;
  const query = userQuery(new URL(request.url).searchParams);
  if (!query) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid user query.");
  try {
    const { users, nextAfter } = await loadAdminUsers(session.token, query, requestId(request));
    return jsonSuccess(request, { users }, 200, { nextAfter });
  } catch (error) { return upstreamFailure(request, error); }
}

const fields = {
  POST: ["login", "email", "password", "admin"],
  PATCH: ["login", "disabled", "admin"],
  DELETE: ["login", "confirmLogin"],
};

async function write(request: Request) {
  const denied = await csrfFailure(request);
  if (denied) return denied;
  const session = await requireAdministrator(request);
  if (!isSession(session)) return session;
  const invalid = () => jsonFailure(request, 400, "BAD_REQUEST", "Invalid user operation.");
  if (new URL(request.url).search || request.headers.has("idempotency-key")) return invalid();
  const body = await objectBody(request, fields[request.method as keyof typeof fields]);
  if (body instanceof Response) return body;
  const login = typeof body.login === "string" && pathPart(body.login);
  if (!login) return invalid();
  if (request.method !== "POST" && login === session.login) return jsonFailure(request, 403, "FORBIDDEN", "Cannot modify your own account here.");
  try {
    const client = requestClient(request);
    const id = requestId(request);
    if (request.method === "POST") {
      const email = accountEmail(body.email);
      const { password, admin = false } = body;
      if (!email || !stringField(password, 256) || Buffer.byteLength(password) < 8 || typeof admin !== "boolean") return invalid();
      const user = await client.adminCreateUser(session.token, { login, email, password, admin }, id);
      return jsonSuccess(request, { user: projectAdminUser({ ...user, email }) }, 201);
    }
    if (request.method === "DELETE") {
      if (body.confirmLogin !== login) return invalid();
      await client.adminDeleteUser(session.token, { login }, id);
    } else if (typeof body.disabled === "boolean" && !("admin" in body)) {
      await client.setDisabled(session.token, { login, disabled: body.disabled }, id);
    } else if (typeof body.admin === "boolean" && !("disabled" in body)) {
      await client.adminSetUserRole(session.token, { login, admin: body.admin }, id);
    } else return invalid();
    if (request.method === "DELETE" || body.disabled === true || "admin" in body) revokeLoginSessions(login);
    if (request.method === "DELETE") removeAccountImports(account(login));
    return noContent(request);
  } catch (error) { return upstreamFailure(request, error); }
}

export { write as POST, write as PATCH, write as DELETE };
