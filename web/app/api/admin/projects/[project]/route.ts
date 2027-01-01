/**
 * [INPUT]: 实例管理员、项目稳定 ID、版本号，以及资料变更、关闭状态或删除确认名称。
 * [OUTPUT]: 变更后的项目摘要或删除成功的 204 响应。
 * [POS]: 项目管理写入只接受单一操作，Core 在写事务内核对目标版本与删除确认。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { named } from "@/lib/access/validation";
import { projectAdminProject } from "@/lib/admin/data";
import { directoryPatch, directoryWrite, invalidDirectoryWrite } from "@/lib/admin/directory-write";
import { jsonSuccess, noContent } from "@/lib/api/errors";
import { positiveInt } from "@/lib/api/opengit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function write(request: Request, { params }: { params: Promise<{ project: string }> }) {
  const deleting = request.method === "DELETE";
  const fields = deleting ? ["version", "confirmName"] : ["version", "name", "description", "closed"];
  return directoryWrite(request, fields, async ({ token, id, body, client }) => {
    const { project } = await params;
    const { version, confirmName, closed } = body;
    if (!/^[a-f0-9]{32}$/.test(project) || typeof version !== "string" || !/^[1-9]\d{0,18}$/.test(version)
      || !positiveInt(version)) return invalidDirectoryWrite(request);
    if (deleting) {
      const parts = typeof confirmName === "string" ? confirmName.split("/") : [];
      if (parts.length !== 2 || !parts.every(named)) return invalidDirectoryWrite(request);
      await client.adminDeleteProject(token, { project, version, confirmName }, id);
      return noContent(request);
    }
    if ("closed" in body && ("name" in body || "description" in body || typeof closed !== "boolean")) {
      return invalidDirectoryWrite(request);
    }
    const patch = typeof closed === "boolean" ? { closed } : directoryPatch(body, 8192);
    if (!patch) return invalidDirectoryWrite(request);
    const result = await client.adminUpdateProject(token, { project, version, ...patch }, id);
    return jsonSuccess(request, { project: projectAdminProject(result) });
  });
}

export { write as PATCH, write as DELETE };
