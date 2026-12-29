/**
 * [INPUT]: 当前真实会话、组织名称和非空的用户名片段。
 * [OUTPUT]: 组织所有者可添加的用户名，排除已有成员和停用账号，精确匹配置顶。
 * [POS]: 添加组织成员弹窗的只读 BFF，逐次核对所有权，不透传用户资料。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { status } from "@grpc/grpc-js";
import { entries, projectMember } from "@/lib/access/contracts";
import { orgPath, requestId } from "@/lib/access/routes";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, pathPart, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { webDataMode } from "@/lib/opengit/data-source";
import { OpenGitGrpcError } from "@/lib/opengit/grpc";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const pageSize = 200;
const resultLimit = 20;

export async function GET(request: Request, context: { params: Promise<{ org: string }> }) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const org = await orgPath(context.params);
  const params = new URL(request.url).searchParams;
  const raw = params.get("q") ?? "";
  if (!org || params.size !== 1 || !/^[a-zA-Z0-9._-]{1,80}$/.test(raw) || raw.includes("..")) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid member search.");
  }
  if (webDataMode() !== "remote") return jsonFailure(request, 404, "NOT_FOUND", "Organization not found.");
  const query = raw.toLowerCase();
  try {
    const client = requestClient(request);
    const id = requestId(request);
    const rows = await client.listMembers(session.token, { name: org }, id);
    const members = entries(rows, "members").map(projectMember).filter(member => !member.team);
    const self = members.find(member => member.login === session.login);
    if (!self) return jsonFailure(request, 404, "NOT_FOUND", "Organization not found.");
    if (self.role !== "owner") return jsonFailure(request, 403, "FORBIDDEN", "Organization owner required.");

    const existing = new Set(members.map(member => member.login));
    const page = await client.listUsers(session.token, { query, limit: String(pageSize) }, id);
    const users = entries(page, "users");
    // ListUsers 按用户名排序，完整输入的账号可能排在首批子串匹配结果之后。
    if (users.length === pageSize && pathPart(query) && !existing.has(query) && !users.some(user => user.login === query)) {
      try {
        const exact = await client.profileByLogin(session.token, query);
        if (exact.login === query) users.push(exact);
      } catch (error) {
        if (!(error instanceof OpenGitGrpcError && error.code === status.NOT_FOUND)) throw error;
      }
    }
    const matches = new Set<string>();
    for (const { login, disabled } of users) {
      if (disabled === false && typeof login === "string" && pathPart(login) === login &&
          login.includes(query) && !existing.has(login)) matches.add(login);
    }
    const logins = matches.delete(query) ? [query, ...matches] : [...matches];
    return jsonSuccess(request, { logins: logins.slice(0, resultLimit) });
  } catch (error) {
    return upstreamFailure(request, error);
  }
}
