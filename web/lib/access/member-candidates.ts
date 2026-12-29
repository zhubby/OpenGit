/**
 * [INPUT]: 已核实组织所有权的会话、用户名片段与组织现有成员。
 * [OUTPUT]: 跨页过滤出至多 20 个可添加的账号，精确匹配置顶。
 * [POS]: 添加成员的服务端检索，分页偏移按上游返回的用户数递增，不按候选数递增。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { status } from "@grpc/grpc-js";
import { OpenGitGrpcError, type ReadonlyOpenGitClient } from "@/lib/opengit/grpc";
import { pathPart } from "@/lib/resource-routes";
import { entries } from "./contracts";

const pageSize = 200;
const resultLimit = 20;

export async function memberCandidates(
  client: Pick<ReadonlyOpenGitClient, "listUsers" | "profileByLogin">,
  token: string, query: string, existing: ReadonlySet<string>, signal: AbortSignal, requestId?: string,
) {
  const matches = new Set<string>();
  for (let after = 0; ; after += pageSize) {
    signal.throwIfAborted();
    const page = await client.listUsers(token, { query, limit: String(pageSize), after: String(after) }, requestId);
    const users = entries(page, "users");
    for (const { login, disabled } of users) {
      if (disabled === false && typeof login === "string" && pathPart(login) === login &&
          login.includes(query) && !existing.has(login) && (matches.size < resultLimit || login === query)) matches.add(login);
    }
    if (users.length < pageSize) break;
    if (matches.size < resultLimit) continue;

    // 候选已满时，仍可能有完整匹配的用户名排在后面的页中。
    if (pathPart(query) && !existing.has(query) && !matches.has(query)) {
      signal.throwIfAborted();
      try {
        const exact = await client.profileByLogin(token, query);
        if (exact.login === query && exact.disabled === false) matches.add(query);
      } catch (error) {
        if (!(error instanceof OpenGitGrpcError && error.code === status.NOT_FOUND)) throw error;
      }
    }
    break;
  }
  const logins = matches.delete(query) ? [query, ...matches] : [...matches];
  return logins.slice(0, resultLimit);
}
