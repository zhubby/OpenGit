/**
 * [INPUT]: 管理员会话、仓库稳定 ID、当前版本和单一管理操作。
 * [OUTPUT]: 编辑、归档或恢复后的仓库摘要，软删除成功返回 204。
 * [POS]: 严格区分资料修改、归档和回收站操作，完整路径与版本由核心在同一事务复核。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { directoryPatch, directoryWrite, invalidDirectoryWrite } from "@/lib/admin/directory-write";
import { projectAdminRepository } from "@/lib/admin/repositories";
import { jsonSuccess, noContent } from "@/lib/api/errors";
import { pathPart, positiveInt } from "@/lib/api/opengit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function write(request: Request, { params }: { params: Promise<{ repo: string }> }) {
  const deleting = request.method === "DELETE";
  const fields = deleting ? ["version", "confirmName"] : ["version", "name", "description", "public", "archived", "restore", "confirmName"];
  return directoryWrite(request, fields, async ({ token, id, body, client }) => {
    const { repo } = await params;
    const { version, confirmName, archived } = body;
    if (!/^[a-f0-9]{32}$/.test(repo) || typeof version !== "string" || !/^[1-9]\d{0,18}$/.test(version) ||
        !positiveInt(version)) return invalidDirectoryWrite(request);
    if (deleting || "restore" in body) {
      const parts = typeof confirmName === "string" ? confirmName.split("/") : [];
      if (parts.length !== 2 || !parts.every(part => pathPart(part) === part) ||
          (!deleting && (body.restore !== true || Object.keys(body).length !== 3))) return invalidDirectoryWrite(request);
      const result = await client.adminSetRepositoryDeleted(token, { repo, version, confirmName, deleted: deleting }, id);
      return deleting ? noContent(request) : jsonSuccess(request, { repository: projectAdminRepository(result) });
    }
    if ("confirmName" in body) return invalidDirectoryWrite(request);
    const patch: Record<string, unknown> = {};
    if ("archived" in body) {
      if (typeof archived !== "boolean" || Object.keys(body).length !== 2) return invalidDirectoryWrite(request);
      patch.archived = archived;
    } else {
      if ("name" in body || "description" in body) {
        const details = directoryPatch(body, 4096);
        if (!details) return invalidDirectoryWrite(request);
        Object.assign(patch, details);
      }
      if ("public" in body) {
        if (typeof body.public !== "boolean") return invalidDirectoryWrite(request);
        patch.public = body.public;
      }
      if (!Object.keys(patch).length) return invalidDirectoryWrite(request);
    }
    const result = await client.adminUpdateRepository(token, { repo, version, ...patch }, id);
    return jsonSuccess(request, { repository: projectAdminRepository(result) });
  });
}

export { write as PATCH, write as DELETE };
