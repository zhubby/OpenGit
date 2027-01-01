/**
 * [INPUT]: 实时管理员身份、同源 CSRF 证明、单组部署设置和归属服务的版本。
 * [OUTPUT]: 仅含公开字段的 Core 与 Web 部署状态，版本过期返回 409。
 * [POS]: Core 负责 Webhook 与监听器，Web 负责导入来源和对外地址，每次写入只修改一个服务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { requireAdministrator } from "@/lib/admin/api";
import { deploymentChange, deploymentFields, projectCoreDeployment } from "@/lib/admin/deployment";
import { readWebDeployment, saveWebDeployment } from "@/lib/admin/web-deployment";
import { jsonFailure, jsonSuccess, requestId } from "@/lib/api/errors";
import { isSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure } from "@/lib/api/security";
import { objectBody } from "@/lib/api/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handle(request: Request) {
  const session = await requireAdministrator(request);
  if (!isSession(session)) return session;
  if (new URL(request.url).search) return jsonFailure(request, 400, "BAD_REQUEST", "Unexpected query parameters.");
  const invalid = () => jsonFailure(request, 400, "BAD_REQUEST", "Invalid deployment settings.");
  try {
    const client = requestClient(request);
    const id = requestId(request);
    let change;
    if (request.method === "PATCH") {
      const failure = await csrfFailure(request);
      if (failure) return failure;
      const body = await objectBody(request, deploymentFields, 40 * 1024);
      if (body instanceof Response) return body;
      change = deploymentChange(body);
      if (!change) return invalid();
    }
    // Web 本地写入前也要通过 Core 的完整管理员门禁。
    const core = projectCoreDeployment(change?.scope === "core"
      ? await client.updateDeploymentSettings(session.token, change.patch, id)
      : await client.getDeploymentSettings(session.token, id));
    const current = readWebDeployment();
    const web = change?.scope === "web"
      ? saveWebDeployment({ ...current, ...change.patch }, session.login)
      : current;
    return jsonSuccess(request, { core, web });
  } catch (error) {
    if (error instanceof Error && error.message === "INVALID") return invalid();
    if (error instanceof Error && error.message === "STALE") return jsonFailure(request, 409, "CONFLICT", "Deployment settings changed.");
    return upstreamFailure(request, error);
  }
}

export { handle as GET, handle as PATCH };
