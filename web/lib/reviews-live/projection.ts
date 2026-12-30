/**
 * [INPUT]: 固定 MR RPC 的响应、工作项和版本历史。
 * [OUTPUT]: 保留批准撤回状态和 int64 字符串的安全评审领域投影。
 * [POS]: 真实 MR BFF 与浏览器之间的显式字段白名单。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { RpcValue } from "@/lib/api/opengit";
const text = (value: unknown) => typeof value === "string" ? value : typeof value === "number" && Number.isSafeInteger(value) ? String(value) : "";
const list = (value: unknown) => Array.isArray(value) ? value : [];
export function mergeItem(item: RpcValue) {
  return { number: text(item.number), title: text(item.title), body: text(item.body), author: text(item.author), state: text(item.state), labels: list(item.labels).map(text), assignee: text(item.assignee), assignees: list(item.assignees).map(text), milestone: text(item.milestone), head: text(item.head), base: text(item.base), draft: item.draft === true, reviewers: list(item.reviewers).map(text), closes: list(item.closes).map(text), version: text(item.version), updated: text(item.updated), created: text(item.created), mergedOid: text(item.mergedOid) };
}
export type LiveMergeItem = ReturnType<typeof mergeItem>;
export function snapshot(item: RpcValue) { return { version: text(item.version), head: text(item.head), base: text(item.base), ancestor: text(item.ancestor) }; }
export type LiveSnapshot = ReturnType<typeof snapshot>;
export function decision(item: RpcValue) {
  return {
    reviewer: text(item.reviewer), verdict: text(item.verdict), withdrawn: item.withdrawn === true,
    body: text(item.body), head: text(item.head), created: text(item.created),
  };
}
export function discussion(item: RpcValue) { return { id: text(item.id), author: text(item.author), body: text(item.body), path: text(item.path), line: text(item.line), oid: text(item.oid), resolved: item.resolved === true, replyTo: text(item.replyTo), outdated: item.outdated === true, created: text(item.created) }; }
export type LiveDiscussion = ReturnType<typeof discussion>;
export function discussionTailCovered(next: string, latest: LiveDiscussion[]) { return latest.some(item => BigInt(item.id) <= BigInt(next)); }
export function historyPage(item: RpcValue) {
  return { versions: list(item.versions).map((group: RpcValue) => ({ snapshot: snapshot((group.snapshot ?? {}) as RpcValue), reviews: list(group.reviews).map(decision), comments: list(group.comments).map(discussion) })), next: text(item.next) || "0", nextCursor: text(item.nextCursor) };
}
export type LiveHistory = ReturnType<typeof historyPage>;
const reasons = new Set(["not open or draft", "no changes", "conflict", "changes requested", "approval required", "unresolved threads", "up-to-date required", "CODEOWNERS invalid", "code owner approval required", "merge access denied", "merge not permitted", "branch behind base", "signed commits required", "merge preview required"]);
export function eligibility(item: RpcValue) {
  return { head: text(item.head), base: text(item.base), reasons: list(item.reasons).map((value: unknown) => { const reason = text(value); return reasons.has(reason) ? reason : "policy requirement"; }), approvals: text(item.approvals), ownerRules: text(item.ownerRules), approvedOwnerRules: text(item.approvedOwnerRules), pendingOwnerPatterns: list(item.pendingOwnerPatterns).map(text), invalidCodeowners: item.invalidCodeowners === true };
}
export function check(item: RpcValue) { return { name: text(item.name), oid: text(item.oid), run: text(item.run), status: text(item.status), issuer: text(item.issuer) }; }
export type LiveMergeDetail = { item: LiveMergeItem; snapshots: LiveSnapshot[]; status: ReturnType<typeof eligibility>; checks: ReturnType<typeof check>[]; history: LiveHistory; comments: LiveDiscussion[]; latestComments: LiveDiscussion[]; commentsNext: string; commentsMore: boolean; login: string; role: string; archived: boolean };
