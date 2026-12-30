/**
 * [INPUT]: MR 投影边界的大整数、领域保护原因及超大历史的续页字段。
 * [OUTPUT]: int64 保持字符串、显式字段白名单和安全策略展示的回归断言。
 * [POS]: 不启动真实服务的评审边界测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { discussion, discussionTailCovered, eligibility, historyPage, mergeItem } from "../lib/reviews-live/projection";
test("preserves exact MR and history integers and hides non-allowlisted details", () => {
  const number = "9223372036854775806";
  expect(mergeItem({ number, version: number, detail: "private detail", token: "private token" })).toMatchObject({ number, version: number });
  expect(mergeItem({ number, detail: "private detail" })).not.toHaveProperty("detail");
  expect(mergeItem({ number, labels: ["bug"], assignees: ["alice"], milestone: "v1", reviewers: ["bob"] })).toMatchObject({ labels: ["bug"], assignees: ["alice"], milestone: "v1", reviewers: ["bob"] });
  expect(discussion({ id: number, replyTo: number, line: number })).toMatchObject({ id: number, replyTo: number, line: number });
  expect(historyPage({ versions: [{ snapshot: { version: number, head: "h" }, reviews: [{ reviewer: "alice", head: "h" }], comments: [{ id: number }] }], next: number, nextCursor: "opaque" })).toMatchObject({ next: number, nextCursor: "opaque", versions: [{ snapshot: { version: number }, comments: [{ id: number }] }] });
});
test("shows fixed policy reasons and does not expose dynamic upstream detail", () => {
  expect(eligibility({ reasons: ["approval required", "check issuer/build", "branch behind base", "/private/data/meta.db"], approvals: "9007199254740993" })).toMatchObject({ reasons: ["approval required", "policy requirement", "branch behind base", "policy requirement"], approvals: "9007199254740993" });
  expect(eligibility({ pendingOwnerPatterns: ["src/**", "docs/**"] })).toMatchObject({ pendingOwnerPatterns: ["src/**", "docs/**"] });
});
test("marks a comment gap only until the contiguous page reaches the latest tail", () => {
  const tail = [discussion({ id: "9007199254740993" }), discussion({ id: "9007199254740994" })];
  expect(discussionTailCovered("9007199254740992", tail)).toBe(false);
  expect(discussionTailCovered("9007199254740993", tail)).toBe(true);
  expect(discussionTailCovered("9007199254740994", tail)).toBe(true);
  expect(discussionTailCovered("9007199254740994", [])).toBe(false);
});
