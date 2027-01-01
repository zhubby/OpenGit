/**
 * [INPUT]: 管理员身份、仓库查询条件或建仓表单和同源 CSRF 证明。
 * [OUTPUT]: 跨所有者仓库目录与游标，或新建仓库的管理摘要。
 * [POS]: 仅管理员可调用，服务端固定初始分支，不代入所有者身份。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { requireAdministrator } from "@/lib/admin/api";
import { directoryName, directoryWrite, invalidDirectoryWrite, validDescription } from "@/lib/admin/directory-write";
import { loadAdminRepositories, projectAdminRepository, repositoryQuery } from "@/lib/admin/repositories";
import { jsonFailure, jsonSuccess, requestId } from "@/lib/api/errors";
import { isSession, upstreamFailure } from "@/lib/api/opengit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await requireAdministrator(request);
  if (!isSession(session)) return session;
  const input = repositoryQuery(new URL(request.url).searchParams);
  if (!input) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository query.");
  try { return jsonSuccess(request, await loadAdminRepositories(session.token, input, requestId(request))); }
  catch (error) { return upstreamFailure(request, error); }
}

export async function POST(request: Request) {
  return directoryWrite(request, ["owner", "name", "description", "public", "readme"], async ({ token, id, body, client }) => {
    const owner = directoryName(body.owner);
    const name = directoryName(body.name);
    const { description, readme } = body;
    if (!owner || !name || !validDescription(description, 4096) || typeof body.public !== "boolean" ||
        typeof readme !== "boolean") return invalidDirectoryWrite(request);
    const result = await client.adminCreateRepository(token, { owner, name, description, public: body.public, branch: "main", readme }, id);
    return jsonSuccess(request, { repository: projectAdminRepository(result) }, 201);
  });
}
