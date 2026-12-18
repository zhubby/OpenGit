/**
 * [INPUT]: 静态 MR、版本快照、评审和检查演示数据。
 * [OUTPUT]: 与仓库隔离的 MR 读取查询，供 P1 原型列表和详情使用。
 * [POS]: 未接入 BFF 前的评审数据边界。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export type MergeState = "OPEN" | "MERGED" | "CLOSED";
export type CheckState = "PASSING" | "RUNNING" | "FAILING";

export type MergeVersion = {
  number: number;
  source: string;
  target: string;
  ancestor: string;
  created: string;
  summary: string;
  additions: number;
  deletions: number;
  diff: string[];
};

export type ReviewComment = {
  id: string;
  author: string;
  decision: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED";
  body: string;
  version: number;
  created: string;
};

export type MergeRequest = {
  repo: string;
  number: number;
  title: string;
  state: MergeState;
  author: string;
  source: string;
  target: string;
  updated: string;
  description: string;
  comments: number;
  versions: MergeVersion[];
  reviews: ReviewComment[];
  checks: { name: string; state: CheckState; detail: string }[];
};

const demoMr: MergeRequest = {
  repo: "alice/demo",
  number: 43,
  title: "Fix event replay",
  state: "OPEN",
  author: "alice",
  source: "fix/stream-retry",
  target: "main",
  updated: "1 min ago",
  description: "Resume repository events from the last client-confirmed cursor after a reconnect.",
  comments: 3,
  versions: [
    {
      number: 3,
      source: "e82a45f",
      target: "b7d3a11",
      ancestor: "c1a0f11",
      created: "1 min ago",
      summary: "Handle epoch changes before replaying events",
      additions: 18,
      deletions: 6,
      diff: [
        "@@ activity.rs:12,7 +12,19 @@",
        "- let last_id = cursor.last_id;",
        "+ let confirmed_id = cursor.confirmed_id;",
        "+ if cursor.epoch != snapshot.epoch {",
        "+     return Err(StreamError::ResyncRequired);",
        "+ }",
        "  events.iter().filter(move |event| event.id > confirmed_id)",
      ],
    },
    {
      number: 2,
      source: "d21b6c4",
      target: "b7d3a11",
      ancestor: "c1a0f11",
      created: "18 min ago",
      summary: "Keep a confirmed cursor on reconnect",
      additions: 11,
      deletions: 3,
      diff: [
        "@@ activity.rs:12,4 +12,12 @@",
        "+ let confirmed_id = cursor.last_id;",
        "+ replay_after(confirmed_id)",
        "  events.iter().filter(move |event| event.id > confirmed_id)",
      ],
    },
    {
      number: 1,
      source: "ab31c09",
      target: "b7d3a11",
      ancestor: "c1a0f11",
      created: "yesterday",
      summary: "Record the last event received by the browser",
      additions: 7,
      deletions: 1,
      diff: [
        "@@ activity.rs:12,2 +12,8 @@",
        "+ let last_id = event.id;",
        "+ save_cursor(last_id);",
      ],
    },
  ],
  reviews: [
    { id: "review-91", author: "mika", decision: "APPROVED", body: "The cursor is now confirmed only after the browser renders the event.", version: 3, created: "2 min ago" },
    { id: "review-88", author: "jules", decision: "CHANGES_REQUESTED", body: "Please handle a changed epoch before replaying old events.", version: 2, created: "22 min ago" },
    { id: "review-82", author: "mika", decision: "COMMENTED", body: "The first version made the reconnect path observable. Good direction.", version: 1, created: "yesterday" },
  ],
  checks: [
    { name: "cargo test", state: "PASSING", detail: "184 tests · 42s" },
    { name: "protocol compatibility", state: "PASSING", detail: "OpenGit 1.7 · 6s" },
    { name: "browser replay", state: "RUNNING", detail: "waiting for a live stream" },
  ],
};

const mergeRequests: MergeRequest[] = [demoMr];

export function mergeRequestsForRepo(repo: string): MergeRequest[] {
  return mergeRequests.filter((item) => item.repo === repo);
}

export function findMergeRequest(repo: string, rawNumber: string): MergeRequest | undefined {
  if (!/^[1-9]\d*$/.test(rawNumber)) return undefined;
  const number = Number(rawNumber);
  if (!Number.isSafeInteger(number)) return undefined;
  return mergeRequests.find((item) => item.repo === repo && item.number === number);
}

export function findMergeVersion(mr: MergeRequest, rawVersion?: string): MergeVersion {
  if (!rawVersion) return mr.versions[0];
  if (!/^[1-9]\d*$/.test(rawVersion)) return mr.versions[0];
  const version = Number(rawVersion);
  return mr.versions.find((item) => item.number === version) ?? mr.versions[0];
}
