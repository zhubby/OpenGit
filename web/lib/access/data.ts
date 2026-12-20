/**
 * [INPUT]: 当前个人令牌与组织或仓库路径。
 * [OUTPUT]: 当前成员关系、团队继承、仓库有效权限来源及显式引用规则。
 * [POS]: 真实权限数据读取，页面和 BFF 复用固定 RPC，无演示回退。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { openGitClient, OpenGitGrpcError } from "@/lib/opengit/grpc";
import { status } from "@grpc/grpc-js";
import { entries, projectOrganization, projectMember, projectParent, projectGrant, projectRule, sourceList, type OrgDetail, type RepositoryAccess } from "./contracts";
export async function organizations(token: string) { return entries(await openGitClient().listOrganizations(token, {}), "organizations").map(projectOrganization); }
export async function organization(token: string, org: string): Promise<OrgDetail> {
  const client = openGitClient();
  const [visible, membersResult, policy, profile] = await Promise.all([organizations(token), client.listMembers(token, { name: org }), client.getOrgPolicy(token, { name: org }), client.profile(token)]);
  const found = visible.find(item => item.name === org);
  if (!found) throw new OpenGitGrpcError(status.NOT_FOUND);
  const members = entries(membersResult, "members").map(projectMember);
  return { organization: found, members, role: String(policy.role ?? "0"), parents: entries(policy, "parents").map(projectParent), canManage: members.some(member => member.login === profile.login && !member.team && member.role === "owner") };
}
export async function repositoryAccess(token: string, repo: string): Promise<RepositoryAccess> {
  const client = openGitClient();
  const repository = await client.getRepository(token, { repo });
  const [grants, rules] = await Promise.all([client.listCollaborators(token, { repo }), client.listRefRules(token, { repo })]);
  const defaults = repository.rules && typeof repository.rules === "object" ? repository.rules as Record<string, unknown> : {};
  return { defaults: { requireMr: defaults.requireMr === true, approvals: String(defaults.approvals ?? "0"), checks: sourceList(defaults.checks), resolveThreads: defaults.resolveThreads === true, protectTags: defaults.protectTags === true }, repo, role: String(repository.role ?? "0"), sources: sourceList(repository.sources), grants: entries(grants, "grants").map(projectGrant), rules: entries(rules, "rules").map(projectRule), canManage: repository.role === "5" && repository.archived !== true };
}
