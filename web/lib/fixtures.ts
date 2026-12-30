/**
 * [INPUT]: 个人公开与私有仓库、组织公开仓库、含跳转和摘要的主页活动、工作项和通知。
 * [OUTPUT]: 带短链接的活动和通知样例，共用展示类型支持远端仓库稳定 ID、可见上游和本人星标。
 * [POS]: Web 展示数据和静态样例，缺失的远端统计不使用样例填充。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { ActivityItem } from "./home-activity";

export type Repo = { id?: string; upstreamId?: string; owner: string; name: string; description: string; branch: string; stars: number | null; starred?: boolean; watched?: boolean; muted?: boolean; updated: string; language: string; role?: string; version?: string; archived?: boolean; visibility: "PRIVATE" | "PUBLIC"; lfsObjects?: string; lfsBytes?: string; quota?: string };
export type Event = { id: string; actor: string; action: string; repo: string; number?: string; branch?: string; count?: number; created: string; tone?: "green" | "amber" | "blue" };
export type Issue = { repo: string; number: number | string; title: string; state: "OPEN" | "CLOSED"; author: string; updated: string; labels: string[]; comments: number | null; kind?: "issue" | "mr" };
export type Notification = { id: string; text: string; time: string; unread: boolean; href: string; activity?: Pick<Event, "actor" | "action" | "number" | "branch" | "count"> };

export const repos: Repo[] = [
  { owner: "alice", name: "demo", description: "A small code host that feels like home.", branch: "main", stars: 12, updated: "2 min ago", language: "Rust", visibility: "PRIVATE" },
  { owner: "alice", name: "terminal-ui", description: "Pixel interfaces for serious tools.", branch: "trunk", stars: 8, updated: "2 hr ago", language: "TypeScript", visibility: "PUBLIC" },
  { owner: "infra", name: "opengit-docs", description: "Operations, policy, and the long way around.", branch: "main", stars: 31, updated: "yesterday", language: "Markdown", visibility: "PUBLIC" },
];

export const issues: Issue[] = [
  { repo: "alice/demo", number: 43, kind: "mr", title: "Fix event replay", state: "OPEN", author: "alice", updated: "1 min ago", labels: [], comments: 0 },
  { repo: "alice/demo", number: 42, title: "SSE reconnect loses the last event", state: "OPEN", author: "mika", updated: "2 min ago", labels: ["bug", "realtime"], comments: 4 },
  { repo: "alice/demo", number: 41, title: "Add a compact tree view for large repos", state: "OPEN", author: "alice", updated: "yesterday", labels: ["enhancement"], comments: 2 },
  { repo: "alice/demo", number: 39, title: "Archive download should expose checksum", state: "OPEN", author: "jules", updated: "41 min ago", labels: ["api"], comments: 7 },
  { repo: "alice/demo", number: 37, title: "Document private CA rotation", state: "CLOSED", author: "alice", updated: "4 days ago", labels: ["docs"], comments: 3 },
];

const demoRepo = "alice/demo";
const tip = "9f3a1c2".padEnd(40, "1");
export const homeActivity: ActivityItem[] = [
  { id: "1843", actor: "alice", action: "mr.created", repo: demoRepo, number: "43", created: "1 min ago",
    kind: "mr", href: "/alice/demo/pulls/43", title: "Fix event replay", reference: "!43", excerpt: "fix/stream-retry → main" },
  { id: "1842", actor: "mika", action: "issue.created", repo: demoRepo, number: "42", created: "2 min ago",
    kind: "issue", href: "/alice/demo/issues/42", title: "SSE reconnect loses the last event", reference: "#42" },
  { id: "1841", actor: "alice", action: "push", repo: demoRepo, created: "18 min ago",
    kind: "push", refType: "heads", href: "/alice/demo/commit/" + tip + "?ref=main", title: "Filter events by cursor", oid: tip, change: "updated", reference: "main" },
  { id: "1840", actor: "jules", action: "comment", repo: demoRepo, number: "39", created: "41 min ago",
    kind: "comment", href: "/alice/demo/issues/39", title: "Archive download should expose checksum", reference: "#39",
    excerpt: "Could we include a SHA-256 checksum next to each archive?" },
  { id: "1839", actor: "mika", action: "push", repo: demoRepo, created: "1 hr ago",
    kind: "push", refType: "heads", href: "/alice/demo/tree?ref=fix%2Fstream-retry", reference: "fix/stream-retry", change: "created" },
  { id: "1838", actor: "alice", action: "release", repo: demoRepo, created: "yesterday",
    kind: "release", href: "/alice/demo/releases/v1.7.2", title: "Resource explorer", reference: "v1.7.2" },
];
export const events: Event[] = homeActivity;

// 按事件 ID 升序，收件箱优先显示较早的未读通知。
export const notifications: Notification[] = [
  { id: "n-1811", text: "You were added as a reviewer on a change", time: "yesterday", unread: false, href: "/alice/demo" },
  { id: "n-1840", text: "jules commented on Issue #39", activity: { actor: "jules", action: "fixture.issue.commented", number: "39" }, time: "41 min ago", unread: true, href: "/alice/demo/issues/39" },
  { id: "n-1842", text: "mika opened Issue #42", activity: { actor: "mika", action: "fixture.issue.opened", number: "42" }, time: "2 min ago", unread: true, href: "/alice/demo/issues/42" },
];
