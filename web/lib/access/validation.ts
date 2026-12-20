/**
 * [INPUT]: 不受信任的组织及权限管理 JSON。
 * [OUTPUT]: 严格字段、名称、角色和引用规则校验后的固定 RPC 参数。
 * [POS]: BFF 写入校验，不接受客户端覆盖仓库和组织路径。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { pathPart } from "@/lib/api/opengit";
import type { Value } from "./contracts";
export function object(value: unknown, fields: readonly string[]): Value | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Value;
  return Object.keys(record).every(key => fields.includes(key)) ? record : null;
}
export function named(value: unknown): value is string { return typeof value === "string" && pathPart(value) === value; }
export function role(value: unknown): value is string { return typeof value === "string" && /^[0-5]$/.test(value); }
export function list(value: unknown, max = 100): value is string[] { return Array.isArray(value) && value.length <= max && value.every(item => typeof item === "string" && item.length > 0 && item.length <= 256); }
export function memberInput(value: unknown, team = false) {
  const input = object(value, team ? ["login", "team", "role"] : ["login", "role"]);
  if (!input || !named(input.login) || typeof input.role !== "string" || !(team ? ["member", "remove"] : ["member", "owner", "remove"]).includes(input.role) || (team && !named(input.team))) return null;
  return { login: input.login, role: input.role, team: team ? String(input.team) : "" };
}
export function grantInput(value: unknown) {
  const input = object(value, ["login", "team", "role"]);
  if (!input || !role(input.role)) return null;
  const login = input.login ?? "";
  const team = input.team ?? "";
  if (typeof login !== "string" || typeof team !== "string" || !!login === !!team || (login && !named(login)) || (team && !named(team))) return null;
  return { login, team, role: input.role };
}
const bools = ["requireMr", "resolveThreads", "denyForce", "denyDelete", "upToDate", "signed", "codeowners"] as const;
const lists = ["checks", "mergeChecks", "pushAllow", "mergeAllow"] as const;
export function ruleInput(value: unknown) {
  const input = object(value, ["pattern", "approvals", "remove", ...bools, ...lists]);
  if (!input || typeof input.pattern !== "string" || input.pattern.length > 256 || !/^refs\/(heads|tags)\/[^\x00-\x20\x7f]+$/.test(input.pattern) || (input.remove !== undefined && typeof input.remove !== "boolean")) return null;
  if (input.remove === true) return Object.keys(input).every(key => key === "pattern" || key === "remove") ? { pattern: input.pattern, remove: true } : null;
  if (typeof input.approvals !== "string" || !/^(?:0|[1-9]\d{0,2})$/.test(input.approvals) || Number(input.approvals) > 100 || bools.some(key => typeof input[key] !== "boolean") || lists.some(key => !list(input[key]))) return null;
  for (const key of ["pushAllow", "mergeAllow"]) if ((input[key] as string[]).some(subject => !(subject.startsWith("team/") ? named(subject.slice(5)) : named(subject)))) return null;
  return input;
}
