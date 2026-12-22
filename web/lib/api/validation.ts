/**
 * [INPUT]: 有界 JSON 请求体及显式字段集合。
 * [OUTPUT]: 经过严格字段校验的对象或固定 BFF 错误。
 * [POS]: 仓库和账号写入的共享输入校验边界，零字段请求可省略请求体。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure } from "./errors";
import { readJsonBody, RequestBodyTooLargeError } from "./security";

export async function objectBody(request: Request, fields: readonly string[], maxBytes = 8192): Promise<Record<string, unknown> | Response> {
  try {
    const value = await readJsonBody(request, maxBytes, fields.length === 0);
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !fields.includes(key))) {
      return jsonFailure(request, 400, "BAD_REQUEST", "Invalid request fields.");
    }
    return value as Record<string, unknown>;
  } catch (error) {
    return jsonFailure(request, error instanceof RequestBodyTooLargeError ? 413 : 400, "BAD_REQUEST", "Invalid JSON request.");
  }
}

export function stringField(value: unknown, max = 4096): value is string {
  return typeof value === "string" && Buffer.byteLength(value, "utf8") <= max;
}

export function branchName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 240
    && !/[\s~^:?*\[\\\x00-\x1f\x7f]/.test(value) && !value.startsWith("-")
    && !value.startsWith("/") && !value.endsWith("/") && !value.endsWith(".")
    && !value.includes("..") && !value.includes("@{") && !value.includes("//")
    && value.split("/").every(part => !part.startsWith(".") && !part.endsWith(".lock"));
}
