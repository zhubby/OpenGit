/**
 * [INPUT]: 同源管理员请求、允许字段和组织、仓库或项目资料。
 * [OUTPUT]: 经过身份复核的单次写入结果与统一错误投影，限制名称和简介的字节长度。
 * [POS]: 组织、仓库与项目管理的共用 BFF 边界，具体路由显式构造 RPC 请求。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, requestId } from "@/lib/api/errors";
import { isSession, pathPart, requestClient, upstreamFailure, type RpcValue } from "@/lib/api/opengit";
import { csrfFailure } from "@/lib/api/security";
import { objectBody, stringField } from "@/lib/api/validation";
import { requireAdministrator } from "./api";

export function invalidDirectoryWrite(request: Request) {
  return jsonFailure(request, 400, "BAD_REQUEST", "Invalid directory operation.");
}

export function directoryName(value: unknown) {
  return typeof value === "string" ? pathPart(value) : null;
}

export function validDescription(value: unknown, maxBytes: number): value is string {
  return stringField(value, maxBytes) && !value.includes("\0");
}

export function directoryPatch(body: RpcValue, maxBytes: number) {
  const patch: { name?: string; description?: string } = {};
  if ("name" in body) {
    const name = directoryName(body.name);
    if (!name) return null;
    patch.name = name;
  }
  if ("description" in body) {
    if (!validDescription(body.description, maxBytes)) return null;
    patch.description = body.description;
  }
  return Object.keys(patch).length ? patch : null;
}

type Mutation = {
  token: string;
  id: string;
  body: RpcValue;
  client: ReturnType<typeof requestClient>;
};

export async function directoryWrite(request: Request, fields: string[], write: (input: Mutation) => Promise<Response>) {
  const denied = await csrfFailure(request);
  if (denied) return denied;
  const session = await requireAdministrator(request);
  if (!isSession(session)) return session;
  if (new URL(request.url).search || request.headers.has("idempotency-key")) return invalidDirectoryWrite(request);
  // 两份 4096 字节的组织简介或一份 8192 字节的项目简介可能包含 JSON 转义。
  const body = await objectBody(request, fields, 52 * 1024);
  if (body instanceof Response) return body;
  try {
    return await write({ token: session.token, id: requestId(request), body, client: requestClient(request) });
  } catch (error) { return upstreamFailure(request, error); }
}
