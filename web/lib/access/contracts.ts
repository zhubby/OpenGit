/**
 * [INPUT]: OpenGit 组织、成员、协作者与引用策略响应。
 * [OUTPUT]: 浏览器使用的显式权限投影，角色与版本始终为十进制字符串。
 * [POS]: 组织和仓库访问管理的数据契约，禁止透传凭据与内部数据。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
export type Organization = { name: string; description: string; avatarSeed?: string };
export type Member = { org: string; login: string; team: string; role: string };
export type Parent = { org: string; parent: string; child: string };
export type Grant = { login: string; team: string; role: string };
export type PathRule = { repo: string; pattern: string; subject: string; action: string; effect: string; priority: string };
export type Rule = { pattern: string; requireMr: boolean; approvals: string; checks: string[]; resolveThreads: boolean; denyForce: boolean; denyDelete: boolean; pushAllow: string[]; mergeAllow: string[]; upToDate: boolean; signed: boolean; codeowners: boolean; mergeChecks: string[] };
export type OrgDetail = { organization: Organization; members: Member[]; role: string; parents: Parent[]; canManage: boolean };
export type DefaultRules = { requireMr: boolean; approvals: string; checks: string[]; resolveThreads: boolean; protectTags: boolean };
export type RepositoryAccess = { repo: string; role: string; sources: string[]; grants: Grant[]; rules: Rule[]; defaults: DefaultRules; canManage: boolean };
export type Value = Record<string, unknown>;
const text = (value: unknown) => typeof value === "string" ? value : "";
const strings = (value: unknown) => Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
export function projectOrganization(value: Value): Organization {
  return { name: text(value.name), description: text(value.description), avatarSeed: text(value.avatarSeed ?? value.avatar_seed) };
}
export function projectMember(value: Value): Member { return { org: text(value.org), login: text(value.login), team: text(value.team), role: text(value.role) }; }
export function projectParent(value: Value): Parent { return { org: text(value.org), parent: text(value.parent), child: text(value.child) }; }
export function projectGrant(value: Value): Grant { return { login: text(value.login), team: text(value.team), role: text(value.role) }; }
export function projectRule(value: Value): Rule {
  return { pattern: text(value.pattern), requireMr: value.requireMr === true, approvals: text(value.approvals) || "0", checks: strings(value.checks), resolveThreads: value.resolveThreads === true, denyForce: value.denyForce === true, denyDelete: value.denyDelete === true, pushAllow: strings(value.pushAllow), mergeAllow: strings(value.mergeAllow), upToDate: value.upToDate === true, signed: value.signed === true, codeowners: value.codeowners === true, mergeChecks: strings(value.mergeChecks) };
}
export function entries(value: Value, key: string): Value[] { return Array.isArray(value[key]) ? value[key].filter((entry): entry is Value => !!entry && typeof entry === "object" && !Array.isArray(entry)) : []; }
export function sourceList(value: unknown): string[] { return strings(value); }
