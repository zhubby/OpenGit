/**
 * [INPUT]: 管理员会话、组织路径、变更前的组织资料及修改或删除请求。
 * [OUTPUT]: 组织摘要与聚合统计、更新后的组织或删除结果。
 * [POS]: 每次请求复核实例管理员权限，组织资料由 Core 在写事务内核对。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { projectOrganization } from "@/lib/access/contracts";
import { object } from "@/lib/access/validation";
import { directoryPatch, directoryWrite, invalidDirectoryWrite, validDescription } from "@/lib/admin/directory-write";
import { jsonFailure, jsonSuccess, noContent } from "@/lib/api/errors";
import { isSession, pathPart, upstreamFailure } from "@/lib/api/opengit";
import { requireAdministrator } from "@/lib/admin/api";
import { loadAdminOrganization } from "@/lib/admin/data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ org: string }> }) {
  const session = await requireAdministrator(request);
  if (!isSession(session)) return session;
  const { org } = await params;
  const name = pathPart(org);
  if (!name) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid organization name.");
  try { return jsonSuccess(request, await loadAdminOrganization(session.token, name, request.headers.get("x-request-id") ?? undefined)); }
  catch (error) { return upstreamFailure(request, error); }
}

async function write(request: Request, { params }: { params: Promise<{ org: string }> }) {
  const deleting = request.method === "DELETE";
  const fields = deleting ? ["expected", "confirmName"] : ["expected", "name", "description"];
  return directoryWrite(request, fields, async ({ token, id, body, client }) => {
    const org = pathPart((await params).org);
    const expected = object(body.expected, ["name", "description", "avatarSeed"]);
    if (!org || !expected || expected.name !== org || !validDescription(expected.description, 4096)
      || typeof expected.avatarSeed !== "string" || (expected.avatarSeed !== "" && !/^[a-f0-9]{32}$/.test(expected.avatarSeed))) {
      return invalidDirectoryWrite(request);
    }
    if (deleting) {
      if (body.confirmName !== org) return invalidDirectoryWrite(request);
      await client.adminDeleteOrganization(token, expected, id);
      return noContent(request);
    }
    const patch = directoryPatch(body, 4096);
    if (!patch) return invalidDirectoryWrite(request);
    const result = await client.adminUpdateOrganization(token, { expected, ...patch }, id);
    return jsonSuccess(request, { organization: projectOrganization(result) });
  });
}

export { write as PATCH, write as DELETE };
