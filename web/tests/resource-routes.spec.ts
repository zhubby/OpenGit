/**
 * [INPUT]: 所有者与仓库名称、系统路径冲突、原始标签和非法路径段。
 * [OUTPUT]: 短链接生成和反向解析、仓库管理路径冲突与 admin/mail 普通仓库路径、发布创建页冲突与编码回归。
 * [POS]: Web 页面、搜索和导航共用路由规则的纯函数测试。
 * [PROTOCOL]: 新增系统路径时同步更新路由规范和 Rust 搜索回归。
 */
import { expect, test } from "@playwright/test";
import { ownerHref, parseOwnerSegment, parseReleaseTag, releaseHref, repositoryHref, repositoryPath } from "../lib/resource-routes";

test("only actual system route collisions escape the owner", () => {
  for (const name of ["api", "docs", "users", "orgs", "repos", "projects"]) {
    expect(ownerHref(name, "members")).toBe(`/~${name}?tab=members`);
    expect(ownerHref(name, "notifications")).toBe(`/~${name}?tab=notifications`);
    expect(repositoryHref(name, "demo")).toBe(`/~${name}/demo`);
    expect(parseOwnerSegment(`~${name}`)).toBe(name);
    expect(parseOwnerSegment(`~${name}`, "demo")).toBe(name);
    expect(parseOwnerSegment(name)).toBeNull();
    expect(parseOwnerSegment(name, "demo")).toBeNull();
  }
  for (const name of ["search", "forgot-password", "reset-password", "verify-email"]) {
    expect(ownerHref(name)).toBe(`/~${name}`);
    expect(parseOwnerSegment(name)).toBeNull();
    expect(repositoryHref(name, "demo")).toBe(`/${name}/demo`);
    expect(parseOwnerSegment("~" + name, "demo")).toBeNull();
  }
  for (const [owner, repo] of [["new", "import"], ["organizations", "new"], ["admin", "health"], ["admin", "settings"],
    ["admin", "repositories"], ["admin", "users"], ["admin", "operations"], ["account", "security"], ["account", "tokens"]]) {
    expect(repositoryHref(owner, repo)).toBe(`/~${owner}/${repo}`);
    expect(parseOwnerSegment(`~${owner}`, repo)).toBe(owner);
    expect(parseOwnerSegment(owner, repo)).toBeNull();
    expect(repositoryHref(owner, "demo")).toBe(`/${owner}/demo`);
  }
  for (const repo of ["members", "settings", "notifications"] as const) {
    expect(ownerHref("infra", repo)).toBe(`/infra?tab=${repo}`);
    expect(repositoryHref("infra", repo)).toBe(`/infra/${repo}`);
    expect(parseOwnerSegment("infra", repo)).toBe("infra");
  }
});

test("owner and repository names round trip at their own route depth", () => {
  for (const [name, path] of [["admin", "/admin"], ["login", "/~login"], ["ridge.svg", "/~ridge.svg"], ["alice", "/alice"]]) {
    expect(ownerHref(name)).toBe(path);
    expect(parseOwnerSegment(path.slice(1))).toBe(name);
    expect(parseOwnerSegment(path.startsWith("/~") ? name : "~" + name)).toBeNull();
  }
  for (const [fullName, path] of [
    ["admin/github-opengit", "/admin/github-opengit"], ["admin/mail", "/admin/mail"], ["login/demo", "/login/demo"],
    ["brand/opengit-logo.png", "/~brand/opengit-logo.png"], ["licenses/react-bits.md", "/~licenses/react-bits.md"],
    ["admin/organizations", "/~admin/organizations"], ["account/audit", "/~account/audit"],
  ]) {
    const [, segment, repo] = path.split("/");
    expect(repositoryPath(fullName)).toBe(path);
    expect(parseOwnerSegment(segment, repo)).toBe(fullName.split("/")[0]);
    expect(parseOwnerSegment(segment.startsWith("~") ? segment.slice(1) : "~" + segment, repo)).toBeNull();
  }
});

test("only canonical names can be parsed or inserted into paths", () => {
  for (const name of ["", ".", "..", "a..b", "a.", "~alice", "Alice", "a/b", "a%2Fb", "a?b", "a#b", "x".repeat(81)]) {
    expect(parseOwnerSegment(name)).toBeNull();
    expect(parseOwnerSegment("alice", name)).toBeNull();
    expect(() => ownerHref(name)).toThrow();
    expect(() => repositoryHref("alice", name)).toThrow();
  }
  for (const fullName of ["alice", "alice/", "/demo", "alice/demo/tree"]) {
    expect(() => repositoryPath(fullName)).toThrow();
  }
});

test("release links preserve slash-separated tags and encode each part once", () => {
  expect(releaseHref("alice/demo", "new")).toBe("/alice/demo/releases/~new");
  expect(releaseHref("alice/demo", "new/test")).toBe("/alice/demo/releases/new/test");
  expect(parseReleaseTag(["~new"])).toBe("new");
  expect(parseReleaseTag(["new", "test"])).toBe("new/test");
  for (const parts of [["new"], ["~new", "test"], ["~other"], ["new/test"], []]) expect(parseReleaseTag(parts)).toBeNull();
  expect(releaseHref("alice/demo", "v1.7.2")).toBe("/alice/demo/releases/v1.7.2");
  expect(releaseHref("admin/health", "发布/v1#%")).toBe("/~admin/health/releases/%E5%8F%91%E5%B8%83/v1%23%25");
  expect(releaseHref("alice/demo", "v1%2Fx")).toBe("/alice/demo/releases/v1%252Fx");
  for (const tag of ["", "/v1", "v1/..", "v1/./x", "a//b", "a\\b", "a\nb"]) {
    expect(() => releaseHref("alice/demo", tag)).toThrow();
  }
});
