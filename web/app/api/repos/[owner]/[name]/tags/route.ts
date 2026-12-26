/**
 * [INPUT]: 已认证会话、仓库路径和 refs/tags 管理字段。
 * [OUTPUT]: 仓库标签列表及创建、移动、删除结果。
 * [POS]: 仓库设置的 Tag 管理 BFF，读取复用 ReadCode，写入复用 ChangeRef。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Buffer } from "node:buffer";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { csrfFailure, readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
import { isSession, repoName, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const oid = /^[0-9a-fA-F]{40}$/;
const control = /[\u0000-\u001f\u007f]/;

function tagName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 240 && !control.test(value)
    && value !== "." && value !== ".." && !value.endsWith("/") && !value.startsWith("/")
    && !value.split("/").some(part => part === "." || part === ".." || part.length === 0);
}

function refName(value: string): string {
  return value.startsWith("refs/tags/") ? value : `refs/tags/${value}`;
}

function target(value: unknown, required: boolean): value is string {
  return typeof value === "string" && value.length <= 512 && !control.test(value) && (required ? value.length > 0 : true);
}

function expected(value: unknown): value is string {
  return value === undefined || value === "" || (typeof value === "string" && oid.test(value));
}

type Context = { params: Promise<{ owner: string; name: string }> };

export async function GET(request: Request, context: Context) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const { owner, name } = await context.params;
  const repo = repoName(owner, name);
  if (!repo || new URL(request.url).search) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid tags query.");
  try {
    const result = await requestClient(request).readCode(session.token, { repo, action: "refs", revision: "" }, request.headers.get("x-request-id") ?? undefined);
    const encoded = result.data instanceof Uint8Array ? Buffer.from(result.data).toString("utf8")
      : typeof result.data === "string" ? Buffer.from(result.data, "base64").toString("utf8") : "";
    const tags = encoded.split("\n").flatMap(line => {
      const [ref, targetOid] = line.trim().split(/\s+/, 2);
      if (!ref?.startsWith("refs/tags/") || !targetOid || !oid.test(targetOid)) return [];
      const name = ref.slice("refs/tags/".length);
      return tagName(name) ? [{ name, ref, target: targetOid }] : [];
    });
    return jsonSuccess(request, { tags });
  } catch (error) {
    return upstreamFailure(request, error);
  }
}

async function mutate(request: Request, context: Context, method: "POST" | "PATCH" | "DELETE") {
  const csrf = await csrfFailure(request);
  if (csrf) return csrf;
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const { owner, name } = await context.params;
  const repo = repoName(owner, name);
  if (!repo || new URL(request.url).search || request.headers.has("idempotency-key")) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid tags request.");
  let body: unknown;
  try {
    body = await readJsonBody(request, 8192);
  } catch (error) {
    return jsonFailure(request, error instanceof RequestBodyTooLargeError ? 413 : 400, "BAD_REQUEST", "Invalid tags body.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid tags body.");
  const value = body as Record<string, unknown>;
  const allowed = method === "POST" ? new Set(["name", "target"]) : new Set(["name", "target", "expected"]);
  if (Object.keys(value).some(key => !allowed.has(key)) || !tagName(value.name) || !expected(value.expected)
    || ((method === "PATCH" || method === "DELETE") && !(typeof value.expected === "string" && oid.test(value.expected)))) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid tag fields.");
  }
  const isDelete = method === "DELETE";
  if (isDelete
    ? value.target !== undefined && (!target(value.target, false) || value.target !== "")
    : !target(value.target, true)) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid tag target.");
  }
  const input = {
    repo,
    name: refName(value.name),
    target: isDelete ? "" : value.target,
    expected: value.expected ?? "",
  };
  try {
    const result = await requestClient(request).changeRef(session.token, input, request.headers.get("x-request-id") ?? undefined);
    return jsonSuccess(request, isDelete ? { deleted: true } : { tag: { name: value.name, ref: input.name, target: String(result.oid ?? input.target) } }, method === "POST" ? 201 : 200);
  } catch (error) {
    return upstreamFailure(request, error);
  }
}

export async function POST(request: Request, context: Context) { return mutate(request, context, "POST"); }
export async function PATCH(request: Request, context: Context) { return mutate(request, context, "PATCH"); }
export async function DELETE(request: Request, context: Context) { return mutate(request, context, "DELETE"); }
