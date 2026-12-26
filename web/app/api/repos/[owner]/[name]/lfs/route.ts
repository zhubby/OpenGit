/**
 * [INPUT]: 已认证会话、仓库路径、提交版本和 LFS pointer 文件路径。
 * [OUTPUT]: 经核心路径权限复核后的真实 LFS 原文件流。
 * [POS]: Web 文件页的 LFS 下载边界，不向浏览器暴露 Basic 凭据或对象 ID 票据。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import * as grpc from "@grpc/grpc-js";
import { jsonFailure } from "@/lib/api/errors";
import { isSession, repoName, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { OpenGitGrpcError } from "@/lib/opengit/grpc";
import { branchName } from "@/lib/api/validation";
import { isCommitOid } from "@/lib/commit-links";
import { isSafeTreePath } from "@/lib/tree";
import { nextAssetFrame, verifiedAssetBody } from "@/lib/releases-live/download";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function pointer(value: unknown): { oid: string; size: bigint } | undefined {
  const bytes = value instanceof Uint8Array ? value : Buffer.isBuffer(value) ? value : undefined;
  if (!bytes) return;
  const lines = Buffer.from(bytes).toString("utf8").split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  if (lines[0] !== "version https://git-lfs.github.com/spec/v1") return;
  const oidLine = lines.slice(1).find((line) => /^oid sha256:[0-9a-f]{64}$/.test(line));
  const sizeLine = lines.slice(1).find((line) => /^size \d+$/.test(line));
  if (!oidLine || !sizeLine || !lines.slice(1).every((line) => /^oid sha256:[0-9a-f]{64}$/.test(line)
    || /^size \d+$/.test(line) || /^ext-[^\s]+\s+.+$/.test(line))) return;
  const oid = oidLine.replace(/^oid sha256:/, "");
  const rawSize = sizeLine.replace(/^size /, "");
  try {
    const size = BigInt(rawSize);
    if (size > BigInt("9223372036854775807")) return;
    return { oid, size };
  } catch { return; }
}

function safeFilename(path: string): string {
  const name = path.split("/").at(-1)?.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 160);
  return name || "lfs-object";
}

export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string }> }) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const { owner, name } = await context.params;
  const repo = repoName(owner, name);
  const query = new URL(request.url).searchParams;
  const revision = query.get("revision");
  const path = query.get("path");
  if (!repo || query.size !== 2 || !revision || !(branchName(revision) || isCommitOid(revision))
    || !path || !isSafeTreePath(path.split("/"))) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid LFS file query.");
  }
  const requestId = request.headers.get("x-request-id") ?? undefined;
  try {
    const client = requestClient(request);
    const pointerResult = await client.readCode(session.token, { repo, action: "file", revision, path }, requestId);
    if (pointerResult.truncated) return jsonFailure(request, 413, "BAD_REQUEST", "LFS pointer is too large.");
    const file = pointer(pointerResult.data);
    if (!file) return jsonFailure(request, 404, "NOT_FOUND", "The selected file is not a Git LFS pointer.");
    if (file.size > BigInt(1024 * 1024 * 1024)) return jsonFailure(request, 413, "BAD_REQUEST", "LFS file exceeds the Web download limit.");
    const source = client.downloadLfs(session.token, { repo, revision, path }, requestId);
    source.on("error", () => {});
    const cancel = () => source.cancel();
    const iterator = source[Symbol.asyncIterator]();
    let first: IteratorResult<{ data?: unknown }>;
    try { first = await nextAssetFrame(iterator, cancel, request.signal); }
    catch (error) {
      cancel();
      throw error && typeof error === "object" && "code" in error
        ? new OpenGitGrpcError(Number(error.code) as grpc.status)
        : new OpenGitGrpcError(grpc.status.UNAVAILABLE);
    }
    const body = verifiedAssetBody(iterator, first, file.size, file.oid, cancel, request.signal);
    return new Response(body, {
      headers: {
        "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename="${safeFilename(path)}"`,
        "content-length": file.size.toString(),
        "x-content-sha256": file.oid,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        ...(requestId ? { "x-request-id": requestId } : {}),
      },
    });
  } catch (error) { return upstreamFailure(request, error); }
}
