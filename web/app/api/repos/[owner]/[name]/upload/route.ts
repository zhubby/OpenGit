/**
 * [INPUT]: 已认证会话、CSRF 和一个待写入 Git 的文件 multipart 数据。
 * [OUTPUT]: 具有 TTL 的临时上传 ID，提交确认时由 commit BFF 消费。
 * [POS]: 在线代码编辑的临时文件边界，不直接修改 Git。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, repoName, requireSession } from "@/lib/api/opengit";
import { csrfFailure } from "@/lib/api/security";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const LIMIT = 16 * 1024 * 1024;
const DIR = join(tmpdir(), "opengit-web-uploads");
export async function POST(request: Request, context: { params: Promise<{ owner: string; name: string }> }) {
  const csrf = await csrfFailure(request);
  if (csrf) return csrf;
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const { owner, name } = await context.params;
  const repository = repoName(owner, name);
  if (!repository) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path.");
  let form: FormData;
  try { form = await request.formData(); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Invalid multipart body."); }
  const file = form.get("file");
  if (!(file instanceof File) || file.size <= 0 || file.size > LIMIT) return jsonFailure(request, 413, "BAD_REQUEST", "File is empty or too large.");
  const id = randomBytes(32).toString("hex");
  try {
    await mkdir(DIR, { recursive: true });
    const now = Date.now();
    for (const entry of await readdir(DIR)) {
      const path = join(DIR, entry); const info = await stat(path).catch(() => undefined);
      if (info && now - info.mtimeMs > 30 * 60 * 1000) await unlink(path).catch(() => undefined);
    }
    await writeFile(join(DIR, id), Buffer.from(await file.arrayBuffer()), { flag: "wx" });
    await writeFile(join(DIR, `${id}.json`), JSON.stringify({ repo: repository, session: createHash("sha256").update(session.token).digest("hex"), created: Date.now(), size: file.size }), { flag: "wx" });
  } catch { await unlink(join(DIR, id)).catch(() => undefined); await unlink(join(DIR, `${id}.json`)).catch(() => undefined); return jsonFailure(request, 503, "UPSTREAM_UNAVAILABLE", "Unable to stage upload."); }
  return jsonSuccess(request, { uploadId: id, name: file.name, size: String(file.size), contentType: file.type || "application/octet-stream" }, 201);
}
