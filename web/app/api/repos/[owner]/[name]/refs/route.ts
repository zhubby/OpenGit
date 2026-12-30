/**
 * [INPUT]: 仓库路径、分支名称和可达提交。
 * [OUTPUT]: 新建分支的提交指向。
 * [POS]: 在线编辑创建分支的受限 BFF，核心再次复核仓库写权限与引用冲突。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { csrfFailure, readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
import { isSession, repoName, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const oid = /^[0-9a-fA-F]{40}$/;
function branchName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 240
    && /^[A-Za-z0-9][A-Za-z0-9._/-]*[A-Za-z0-9]$/.test(value)
    && !value.includes("..") && !value.includes("//") && !value.includes("@{")
    && !/[~^:?*[\\\]\s]/.test(value) && !value.split("/").some(part => part === "." || part === ".." || part.endsWith(".lock"));
}

export async function POST(request: Request, context: { params: Promise<{ owner: string; name: string }> }) {
  const csrf = await csrfFailure(request); if (csrf) return csrf;
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name } = await context.params;
  const repo = repoName(owner, name);
  if (!repo || new URL(request.url).search) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid refs request.");
  let raw: unknown;
  try { raw = await readJsonBody(request, 8192); } catch (error) { return jsonFailure(request, error instanceof RequestBodyTooLargeError ? 413 : 400, "BAD_REQUEST", "Invalid refs body."); }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid refs body.");
  const value = raw as Record<string, unknown>;
  if (Object.keys(value).some(key => !["name", "target"].includes(key)) || !branchName(value.name) || typeof value.target !== "string" || !oid.test(value.target)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid branch fields.");
  try {
    const result = await requestClient(request).changeRef(session.token, { repo, name: `refs/heads/${value.name}`, target: value.target, expected: "" }, request.headers.get("x-request-id") ?? undefined);
    return jsonSuccess(request, { branch: { name: value.name, target: String(result.oid ?? value.target) } }, 201);
  } catch (error) { return upstreamFailure(request, error); }
}
