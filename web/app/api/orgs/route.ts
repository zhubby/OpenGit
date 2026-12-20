/**
 * [INPUT]: 当前完整个人会话、组织名称与说明。
 * [OUTPUT]: 当前账号的真实组织列表或新建组织，省略凭据。
 * [POS]: ListOrganizations 和 CreateOrganization 固定 BFF 入口。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonSuccess } from "@/lib/api/errors";
import { isSession, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { organizations } from "@/lib/access/data";
import { projectOrganization } from "@/lib/access/contracts";
import { named, object } from "@/lib/access/validation";
import { noQuery, readMutation, requestId } from "@/lib/access/routes";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const query = noQuery(request); if (query) return query;
  const session = await requireSession(request); if (!isSession(session)) return session;
  try { return jsonSuccess(request, { organizations: await organizations(session.token) }); }
  catch (error) { return upstreamFailure(request, error); }
}
export async function POST(request: Request) {
  const parsed = await readMutation(request, value => {
    const input = object(value, ["name", "description"]);
    return input && named(input.name) && typeof input.description === "string" && input.description.length <= 4096 ? { name: input.name, description: input.description } : null;
  });
  if (parsed instanceof Response) return parsed;
  try { return jsonSuccess(request, { organization: projectOrganization(await requestClient(request).createOrganization(parsed.session.token, parsed.input, requestId(request))) }, 201); }
  catch (error) { return upstreamFailure(request, error); }
}
