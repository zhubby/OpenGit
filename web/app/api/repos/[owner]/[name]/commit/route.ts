/**
 * [INPUT]: 单文件或批量文件变更，内容可直接传入或引用临时上传 ID。
 * [OUTPUT]: 新提交 OID。
 * [POS]: CommitFile/CommitFiles 固定 BFF，消费 Web 临时上传并执行一次性清理。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { createHash } from "node:crypto";
import { readFile, stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, repoName, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody } from "@/lib/api/security";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const uploadDir = join(tmpdir(), "opengit-web-uploads");
function validFile(row: unknown): row is Record<string, unknown> {
  if (!row || typeof row !== "object" || Array.isArray(row)) return false;
  const value = row as Record<string, unknown>;
  return typeof value.path === "string" && typeof value.message === "string"
    && (typeof value.content === "string" || typeof value.uploadId === "string")
    && (value.delete === undefined || typeof value.delete === "boolean")
    && !(value.delete === true && typeof value.uploadId === "string");
}
function validUploadId(value: unknown): value is string { return typeof value === "string" && /^[a-f0-9]{64}$/.test(value); }
export async function POST(request: Request, context: { params: Promise<{ owner: string; name: string }> }) {
  const csrf = await csrfFailure(request);
  if (csrf) return csrf;
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const { owner, name } = await context.params;
  const repo = repoName(owner, name);
  if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path.");
  let value: unknown;
  try { value = await readJsonBody(request, 2_000_000); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Invalid commit body."); }
  const body = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const files = Array.isArray(body.files) ? body.files : [body];
  if (!files.length || files.length > 100 || files.some(row => !validFile(row))) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid file change.");
  const mapped: Array<Record<string, unknown>> = [];
  const consumed: Array<string> = [];
  const seenUploads = new Set<string>();
  try {
    for (const row of files) {
      const item = row as Record<string, unknown>;
      let content: Buffer;
      if (typeof item.uploadId === "string") {
        if (!validUploadId(item.uploadId)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid upload.");
        if (seenUploads.has(item.uploadId)) return jsonFailure(request, 400, "BAD_REQUEST", "Upload reused in one commit.");
        seenUploads.add(item.uploadId);
        const metadata = JSON.parse(await readFile(join(uploadDir, `${item.uploadId}.json`), "utf8")) as Record<string, unknown>;
        const created = Number(metadata.created);
        const info = await stat(join(uploadDir, item.uploadId));
        if (metadata.repo !== repo || metadata.session !== createHash("sha256").update(session.token).digest("hex") || !Number.isFinite(created) || Date.now() - created > 30 * 60 * 1000 || Number(metadata.size) !== info.size) throw new Error("upload authorization");
        content = await readFile(join(uploadDir, item.uploadId));
        consumed.push(item.uploadId);
      } else content = Buffer.from(String(item.content));
      mapped.push({ repo, branch: String(item.branch ?? body.branch ?? ""), path: String(item.path), content, message: String(item.message ?? body.message ?? ""), expected: String(item.expected ?? body.expected ?? ""), delete: item.delete === true });
    }
  } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Upload expired or unavailable."); }
  if (mapped.some(row => !row.branch || !row.message || !/^[^\x00-\x20\x7f]+$/.test(String(row.path)))) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid commit fields.");
  try {
    const result = mapped.length === 1
      ? await requestClient(request).commitFile(session.token, mapped[0], request.headers.get("x-request-id") ?? undefined)
      : await requestClient(request).commitFiles(session.token, { files: mapped }, request.headers.get("x-request-id") ?? undefined);
    await Promise.all(consumed.flatMap(id => [unlink(join(uploadDir, id)).catch(() => undefined), unlink(join(uploadDir, `${id}.json`)).catch(() => undefined)]));
    return jsonSuccess(request, { commit: result });
  } catch (error) { return upstreamFailure(request, error); }
}
