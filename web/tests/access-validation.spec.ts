/**
 * [INPUT]: 权限管理输入边界与含敏感附加字段的上游投影。
 * [OUTPUT]: 名称、角色、成员、引用规则和显式响应字段的离线反例回归。
 * [POS]: 权限 BFF 纯校验测试，不替代真实服务端授权验收。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { grantInput, memberInput, named, role, ruleInput } from "../lib/access/validation";
import { projectGrant, projectMember, projectRule } from "../lib/access/contracts";
const rule = { pattern: "refs/heads/stable/*", approvals: "1", requireMr: true, resolveThreads: true, denyForce: true, denyDelete: true, upToDate: true, signed: false, codeowners: false, checks: ["issuer/build"], mergeChecks: [], pushAllow: ["team/developers"], mergeAllow: ["alice"] };
test("access names and roles reject coercion, traversal and privilege field injection", () => {
  for (const value of ["Alice", "../alice", "a..b", "name.", "a/b", "", "a".repeat(81)]) expect(named(value)).toBe(false);
  for (const value of [0, 5, "6", "01", "-1", "1e0"]) expect(role(value)).toBe(false);
  expect(role("4")).toBe(true);
  expect(memberInput({ login: "reader", role: "member" })).toEqual({ login: "reader", role: "member", team: "" });
  expect(memberInput({ login: "reader", role: "owner", org: "other" })).toBeNull();
  expect(memberInput({ login: "reader", role: "owner", team: "dev" }, true)).toBeNull();
  expect(memberInput({ login: "reader", role: "remove", team: "dev" }, true)).toEqual({ login: "reader", role: "remove", team: "dev" });
});
test("collaborator changes require one subject and decimal role with no extra fields", () => {
  expect(grantInput({ login: "reader", role: "2" })).toEqual({ login: "reader", team: "", role: "2" });
  expect(grantInput({ team: "dev", role: "0" })).toEqual({ login: "", team: "dev", role: "0" });
  for (const value of [{ login: "reader", team: "dev", role: "5" }, { role: "1" }, { login: "reader", role: 5 }, { login: "reader", role: "1", repo: "other/repo" }]) expect(grantInput(value)).toBeNull();
});
test("reference rules validate complete replacements and precise removal bodies", () => {
  expect(ruleInput(rule)).toEqual(rule);
  expect(ruleInput({ pattern: rule.pattern, remove: true })).toEqual({ pattern: rule.pattern, remove: true });
  for (const value of [{ ...rule, approvals: "101" }, { ...rule, approvals: "01" }, { ...rule, signed: "false" }, { ...rule, repo: "other/repo" }, { ...rule, pattern: "main" }, { ...rule, pushAllow: ["team/../root"] }, { ...rule, remove: true }, { ...rule, mergeChecks: new Array(101).fill("issuer/check") }]) expect(ruleInput(value)).toBeNull();
});
test("access projections never pass through credentials or internal fields", () => {
  expect(projectGrant({ login: "reader", team: "", role: "4", token: "private", detail: "private" })).toEqual({ login: "reader", team: "", role: "4" });
  expect(projectMember({ org: "org", login: "reader", team: "dev", role: "member", email: "private" })).toEqual({ org: "org", login: "reader", team: "dev", role: "member" });
  const projected = projectRule({ ...rule, token: "private", path: "private" });
  expect(projected.approvals).toBe("1"); expect(JSON.stringify(projected)).not.toContain("private");
});
