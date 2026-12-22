/**
 * [INPUT]: 当前用户会话、仓库名、版本和仓内图片路径。
 * [OUTPUT]: 通过 ReadCode 权限校验且未截断的位图，或脱敏的 BFF 错误。
 * [POS]: 仓库概览 README 同源图片入口，仅按文件签名识别固定格式。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { jsonFailure, requestId } from "@/lib/api/errors";
import { isSession, repoName, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { branchName, stringField } from "@/lib/api/validation";
import { isSafeTreePath } from "@/lib/tree";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function imageType(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" && bytes.toString("latin1", 12, 16) === "IHDR") return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (["GIF87a", "GIF89a"].includes(bytes.toString("latin1", 0, 6))) return "image/gif";
  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 15) === "WEBPVP8") return "image/webp";
}

export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string }> }) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const { owner, name } = await context.params;
  const repo = repoName(owner, name);
  const query = new URL(request.url).searchParams;
  const revision = query.get("revision");
  const path = query.get("path");
  if (!repo || query.size !== 2 || !branchName(revision) || !stringField(path) || !isSafeTreePath(path.split("/"))) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository image query.");
  }

  const id = requestId(request);
  try {
    const { data, truncated } = await requestClient(request).readCode(session.token, { repo, action: "file", revision, path }, id);
    const type = !truncated && Buffer.isBuffer(data) && imageType(data);
    if (!type) return jsonFailure(request, 404, "NOT_FOUND", "Image unavailable.");
    return new Response(new Uint8Array(data), {
      headers: {
        "content-type": type,
        "cache-control": "private, no-store",
        "cross-origin-resource-policy": "same-origin",
        "content-security-policy": "default-src 'none'; sandbox",
        "x-content-type-options": "nosniff",
        "x-request-id": id,
      },
    });
  } catch (error) {
    return upstreamFailure(request, error);
  }
}
