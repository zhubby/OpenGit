/**
 * [INPUT]: 主页统计、同秒跨仓事件与受权限约束的资源详情。
 * [OUTPUT]: 保留大整数与采样标志，验证最新五条、单次聚合内工作项去重、精确评论、资源短链接跳转与脱敏降级。
 * [POS]: 主页服务端投影回归，真实 TLS 与账号隔离由 live 套件覆盖。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { status } from "@grpc/grpc-js";
import { repos } from "../lib/fixtures";
import { describeActivities, repositoryActivity } from "../lib/home-activity";
import { projectHomeStats } from "../lib/home-stats";
import { OpenGitGrpcError, type ReadonlyOpenGitClient } from "../lib/opengit/grpc";

test("projects home statistics without losing int64 values", () => {
  const stats = projectHomeStats({
    from: "1", to: "9223372036854775807", windowDays: "90", bucketDays: "1", timezone: "UTC", branchScope: "default",
    eventTypes: ["commit"], commitTrend: [{ start: "1", end: "2", commits: "9223372036854775807" }],
    languages: [{ language: "Rust", files: "9223372036854775807" }], totalContributions: "9223372036854775807",
    repositories: "3", openIssues: "2", openMergeRequests: "1", sampled: true, truncated: false,
    visibilityVersion: "v1", languageFilter: "",
  });
  expect(stats.totalContributions).toBe("9223372036854775807");
  expect(stats.commitTrend[0].commits).toBe("9223372036854775807");
  expect(stats.sampled).toBe(true);
});

test("rejects malformed home statistics", () => {
  expect(() => projectHomeStats({ windowDays: "01", bucketDays: "1", timezone: "UTC" })).toThrow();
});

const first = { ...repos[0], id: "r1" };
const second = { ...repos[1], id: "r2" };
const oid = "a".repeat(40);
const pushDetail = JSON.stringify({ key: "refs/heads/docs/stable", old: "0".repeat(40), new: oid });
const eventId = (index: number) => String(BigInt("9007199254740992") + BigInt(index));
function event(repo: string, index: number, action: string, detail: string, number = "0") {
  return { repo, id: eventId(index), created: "1800000000", actor: "alice", action, detail, number };
}
type Client = Pick<ReadonlyOpenGitClient, "listEvents" | "readCode" | "getRelease" | "getItem" | "listCommentPage">;

test("merges same-second int64 events before fetching details for only the latest five", async () => {
  const calls: string[] = [];
  const client: Client = {
    async listEvents(token, query) {
      expect(token).toBe("viewer");
      expect(query).toEqual({ repo: query.repo, latest: true, limit: "5" });
      return { events: query.repo === first.id ? [
        event(first.id, 0, "issue.created", "too old", "1"),
        event(first.id, 2, "release", "v2"),
        event(first.id, 4, "comment", "9007199254740993", "9"),
      ] : [
        event(second.id, 1, "push.options", "private options"),
        event(second.id, 3, "review", "approve", "2"),
        event(second.id, 5, "push", pushDetail),
      ] };
    },
    async getItem(_, query) {
      calls.push(String(query.number));
      return query.number === "9" ? { kind: "issue", title: "Restore search" }
        : { kind: "mr", title: "New guide", head: "docs", base: "main" };
    },
    async listCommentPage(_, query) {
      expect(query).toEqual({ repo: first.id, number: "9", after: "9007199254740992", limit: "1" });
      return { comments: [{ id: "9007199254740993", author: "alice", body: "First\n  line " + "字".repeat(200) }] };
    },
    async readCode(_, query) {
      expect(query).toEqual({ repo: second.id, action: "commit", revision: oid });
      return { oid, data: Buffer.from(JSON.stringify({ oid, summary: "Document deployment", message: "private body" })) };
    },
    async getRelease() { return { tag: "v2", draft: false, name: "Version two" }; },
  };
  const pages = await Promise.all([first, second].map(repo => repositoryActivity(client, "viewer", repo)));
  const items = await describeActivities(client, "viewer", pages.flat());
  expect(items.map(item => item.id)).toEqual([5, 4, 3, 2, 1].map(eventId));
  expect(calls.sort()).toEqual(["2", "9"]);
  expect(items[0]).toMatchObject({ title: "Document deployment", refType: "heads", reference: "docs/stable", change: "created",
    href: "/alice/terminal-ui/commit/" + oid + "?ref=docs%2Fstable" });
  expect(items[1]).toMatchObject({ reference: "#9", title: "Restore search", excerpt: "First line " + "字".repeat(129) + "…" });
  expect(items[2]).toMatchObject({ reference: "!2", verdict: "approve", excerpt: "docs → main" });
  expect(items[3]).toMatchObject({ title: "Version two", href: "/alice/demo/releases/v2" });
  expect(JSON.stringify(items)).not.toMatch(/private|detail|repoId|too old/);
});

test("omits inaccessible repositories, restricted commit details, mismatched comments and draft releases", async () => {
  const client: Client = {
    async listEvents(_, query) {
      if (query.repo === second.id) throw new OpenGitGrpcError(status.PERMISSION_DENIED);
      return { events: [
        event(first.id, 1, "comment", "12", "3"), event(first.id, 2, "comment", "13", "4"),
        event(first.id, 3, "push", pushDetail), event(first.id, 4, "release", "hidden"),
        event(second.id, 5, "repository.created", "unrelated"),
      ] };
    },
    async readCode() { throw new OpenGitGrpcError(status.FAILED_PRECONDITION); },
    async getItem() { return { kind: "issue", title: "Visible" }; },
    async listCommentPage(_, query) {
      return { comments: [{ id: "13", author: query.number === "3" ? "alice" : "bob", body: "hidden text" }] };
    },
    async getRelease() { return { tag: "hidden", name: "Draft", draft: true }; },
  };
  expect(await repositoryActivity(client, "viewer", second)).toEqual([]);
  const items = await describeActivities(client, "viewer", await repositoryActivity(client, "viewer", first));
  expect(items).toHaveLength(4);
  expect(items[1]).toMatchObject({ href: "/alice/demo", reference: "docs/stable" });
  expect(JSON.stringify(items)).not.toMatch(/hidden|Draft|unrelated|excerpt|oid|aaaaaaa/);
});

test("shares one item read only for the same repository and activity request", async () => {
  const reads: string[] = [];
  const client: Client = {
    async listEvents() { return {}; }, async readCode() { return {}; }, async getRelease() { return {}; },
    async getItem(token, query) {
      reads.push(`${token}/${query.repo}/${query.number}`);
      return { kind: "issue", title: String(query.repo) };
    },
    async listCommentPage(_, query) {
      const id = String(Number(query.after) + 1);
      return { comments: [{ id, author: "alice", body: "body " + id }] };
    },
  };
  const candidates = [first, first, second].map((repo, index) => ({
    ...event(repo.id, index, "comment", String(index + 1), "1"),
    repoId: repo.id, repo: repo.owner + "/" + repo.name,
  }));
  for (const viewer of ["one", "two"]) {
    const items = await describeActivities(client, viewer, candidates);
    expect(items.map(item => item.title)).toEqual(["r2", "r1", "r1"]);
    expect(items.map(item => item.excerpt)).toEqual(["body 3", "body 2", "body 1"]);
  }
  expect(reads).toEqual(["one/r2/1", "one/r1/1", "two/r2/1", "two/r1/1"]);
});
