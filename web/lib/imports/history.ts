/**
 * [INPUT]: GitHub.com、GHES、GitLab.com 或自建 GitLab 实例、只读 Token 和服务端分页位置。
 * [OUTPUT]: Octokit / GitBeaker 采集的有界 HistoryRecord 批次与排除数量。
 * [POS]: 复用仓库列表的受控传输，限制请求和父项链接的实例路径，按来源隔离历史映射。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Octokit } from "@octokit/rest";
import type { Dispatcher } from "undici";
import { createHash } from "node:crypto";
import { gitlabClient, sourceAgent, transport, withinApi } from "./transport";
import { instances } from "./instances";
import { parseSource, type Instance } from "./source";

type Row = Record<string, unknown>;
type Stage = "labels" | "milestones" | "issues" | "pulls" | "comments" | "reviews" | "notes";
type Cursor = { id: number; stage: Stage; page: number; parents: number[]; resume?: Stage; more?: boolean; parentPage?: number };
type Input = { source: string; token?: string; cursor?: string; signal?: AbortSignal; instances?: Instance[] };
const pageSize = 10;
const row = (v: unknown): Row => v && typeof v === "object" && !Array.isArray(v) ? v as Row : {};
const text = (v: unknown) => typeof v === "string" ? v : "";
function positive(v: unknown) {
  if (!Number.isSafeInteger(v) || Number(v) < 1) throw new Error("HISTORY_ID");
  return Number(v);
}
function seconds(v: unknown) {
  if (!v) return "0";
  const n = Date.parse(text(v));
  if (!Number.isFinite(n)) throw new Error("HISTORY_TIME");
  return String(Math.floor(n / 1000));
}
function cursor(value: Cursor | undefined) {
  return value ? Buffer.from(JSON.stringify(value)).toString("base64url") : "";
}
const nextStage: Partial<Record<Stage, Stage>> = { labels: "milestones", milestones: "issues", issues: "pulls" };

function advance(c: Cursor, hub: boolean, more: boolean, parents: number[]) {
  if (more && c.page >= 100000) throw new Error("HISTORY_LIMIT");
  if (c.resume) {
    if (more) return cursor({ ...c, page: c.page + 1 });
    if (c.parents.length > 1) return cursor({ ...c, page: 1, parents: c.parents.slice(1) });
    return advance({ id: c.id, page: positive(c.parentPage), stage: c.resume, parents: [] }, hub, !!c.more, []);
  }
  if (parents.length) return cursor({ id: c.id, stage: hub ? "reviews" : "notes", resume: c.stage, parentPage: c.page, parents, more, page: 1 });
  if (more) return cursor({ ...c, page: c.page + 1 });
  const stage = hub && c.stage === "pulls" ? "comments" : nextStage[c.stage];
  return cursor(stage && { id: c.id, stage, page: 1, parents: [] });
}

function mapRecord(v: Row, c: Cursor, hub: boolean, path: string, base: URL): Row | undefined {
  const { stage } = c;
  const isLabel = stage === "labels";
  const meta = isLabel || stage === "milestones";
  const isMR = stage === "pulls";
  const review = stage === "reviews";
  const comment = stage === "comments" || stage === "notes";
  if (hub && stage === "issues" && v.pull_request) return;
  if (!hub && (v.confidential === true || v.internal === true || v.system === true ||
    stage === "issues" && v.confidential !== false ||
    stage === "notes" && (v.system !== false || (v.internal !== false && v.confidential !== false) || v.type === "DiffNote"))) return;
  const actor = row(hub ? (meta ? v.creator : v.user) : v.author);
  const record: Row = { externalId: String(positive(v.id)), created: seconds(review ? v.submitted_at : v.created_at),
    updated: seconds(v.updated_at), author: text(hub ? actor.login : actor.username) || (meta ? "" : "ghost"),
    authorId: actor.id == null ? "" : String(positive(actor.id)) };
  if (meta) return { ...record, kind: isLabel ? "label" : "milestone",
    title: text(isLabel ? v.name : v.title), body: text(v.description), color: isLabel ? text(v.color).replace(/^#/, "") : "",
    state: !hub && v.state === "active" ? "open" : text(v.state) };
  if (review || comment) {
    if (!text(v.body).trim() && comment) return;
    let number = c.parents[0];
    if (hub) {
      const parent = new URL(text(review ? v.pull_request_url : v.issue_url));
      const prefix = "repos/" + path + (review ? "/pulls/" : "/issues/");
      const resource = parent.pathname.slice(base.pathname.length);
      const id = resource.slice(prefix.length);
      if (!withinApi(parent, base) || parent.search || parent.hash ||
        !resource.toLowerCase().startsWith(prefix.toLowerCase()) || !/^[1-9]\d*$/.test(id)) throw new Error("HISTORY_PARENT");
      const parsed = positive(Number(id));
      if (review && parsed !== number) throw new Error("HISTORY_PARENT");
      number = parsed;
    } else if (v.noteable_iid != null && v.noteable_iid !== number) throw new Error("HISTORY_PARENT");
    const result = { ...record, kind: review ? "review" : "comment", number: String(positive(number)), body: text(v.body) };
    if (!review) return result;
    const verdict = new Map([["APPROVED","approve"],["CHANGES_REQUESTED","changes"],["COMMENTED","comment"],["DISMISSED","dismissed"]]).get(text(v.state));
    return verdict && v.submitted_at ? { ...result, verdict, oid: text(v.commit_id) } : undefined;
  }
  const state = v.merged_at || v.merged || v.state === "merged" ? "merged" : v.state === "opened" ? "open" : text(v.state);
  return { ...record, kind: isMR ? "mr" : "issue", number: String(positive(hub ? v.number : v.iid)), title: text(v.title),
    body: text(hub ? v.body : v.description), state, milestone: text(row(v.milestone).title),
    labels: Array.isArray(v.labels) ? v.labels.map(l => typeof l === "string" ? l : text(row(l).name)) : [],
    ...(isMR ? { head: text(hub ? row(v.head).ref : v.source_branch), base: text(hub ? row(v.base).ref : v.target_branch),
      draft: v.draft === true, oid: state === "merged" ? text(v.merge_commit_sha) : "" } : {}) };
}

function historySource(source: string, configured: Instance[] = []) {
  const parsed = parseSource(source, instances(configured));
  if (!parsed) throw new Error("HISTORY_SOURCE");
  return parsed;
}

export async function collect(input: Input, agent: Dispatcher) {
  return collectPage(input, agent, historySource(input.source, input.instances));
}

async function collectPage(input: Input, agent: Dispatcher, parsed: ReturnType<typeof historySource>) {
  const { provider, instance, source: repository } = parsed;
  const path = repository.slice(instance.length + 1, -4);
  const hub = provider === "github" || provider === "ghes";
  const baseUrl = provider === "github" ? "https://api.github.com" : instance + (hub ? "/api/v3" : "/api/v4");
  const base = new URL(baseUrl + "/");
  const get = transport(base, agent, input.signal);
  const c: Cursor = input.cursor ? JSON.parse(Buffer.from(input.cursor, "base64url").toString()) : { id: 0, stage: "labels", page: 1, parents: [] };
  const first = !input.cursor;
  const data: unknown[] = [];
  let more = false;
  if (hub) {
    const [owner, repo] = path.split("/");
    const api = new Octokit({ baseUrl, auth: input.token || undefined, request: { fetch: async (url: string, init: RequestInit) => {
      const r = await get(url, Object.fromEntries(new Headers(init.headers)));
      return new Response(r.data, { status: r.status, headers: r.headers });
    } }, log: { debug() {}, info() {}, warn() {}, error() {} } });
    {
      const project = (await api.repos.get({ owner, repo })).data;
      if ((!first && c.id !== project.id) || project.full_name.toLowerCase() !== path.toLowerCase()) throw new Error("HISTORY_PROJECT");
      c.id = positive(project.id);
    }
    const params = { owner, repo, per_page: pageSize, page: c.page };
    const result = await (async () => {
      switch (c.stage) {
        case "labels": return api.issues.listLabelsForRepo(params);
        case "milestones": return api.issues.listMilestones({ ...params, state: "all" });
        case "issues": return api.issues.listForRepo({ ...params, state: "all", sort: "created", direction: "asc" });
        case "pulls": return api.pulls.list({ ...params, state: "all", sort: "created", direction: "asc" });
        case "comments": return api.issues.listCommentsForRepo({ ...params, sort: "created", direction: "asc" });
        case "reviews": return api.pulls.listReviews({ ...params, pull_number: positive(c.parents[0]) });
        default: throw new Error("HISTORY_PAGE");
      }
    })();
    data.push(...result.data);
    more = /rel="next"/.test(result.headers.link || "");
  } else {
    const api = gitlabClient(instance, get, input.token);
    if (first) {
      const project = await api.Projects.show(path);
      if (project.path_with_namespace.toLowerCase() !== path.toLowerCase()) throw new Error("HISTORY_PROJECT");
      c.id = positive(project.id);
    }
    const params = { perPage: pageSize, page: positive(c.page), showExpanded: true as const };
    const projectId = positive(c.id);
    const result = await (async () => {
      switch (c.stage) {
        case "labels": return api.ProjectLabels.all(projectId, params);
        case "milestones": return api.ProjectMilestones.all(projectId, params);
        case "issues": return api.Issues.all({ ...params, projectId, scope: "all", orderBy: "created_at", sort: "asc" });
        case "pulls": return api.MergeRequests.all({ ...params, projectId, scope: "all", orderBy: "created_at", sort: "asc" });
        case "notes": return (c.resume === "issues" ? api.IssueNotes : api.MergeRequestNotes).all(projectId, positive(c.parents[0]), { ...params, sort: "asc" });
        default: throw new Error("HISTORY_PAGE");
      }
    })();
    data.push(...result.data);
    more = !!result.paginationInfo.next || data.length === pageSize;
  }
  if (data.length > pageSize) throw new Error("HISTORY_PAGE");
  const parents: number[] = [];
  const records: Row[] = [];
  for (const item of data) {
    const v = row(item);
    if (!hub && v.project_id != null && v.project_id !== c.id) throw new Error("HISTORY_PROJECT");
    const mapped = mapRecord(v, c, hub, path, base);
    if (!mapped) continue;
    if (mapped.kind === "mr" || !hub && mapped.kind === "issue") parents.push(positive(Number(mapped.number)));
    records.push(mapped);
  }
  const suffix = c.resume || c.stage;
  const instanceId = createHash("sha256").update(instance).digest("hex").slice(0,24);
  const source = provider === "github" ? "github.com/" + path
    : provider === "ghes" ? "ghes/" + instanceId + "/" + c.id
    : "gl/" + instanceId + "/" + c.id + (suffix === "issues" ? "/issues" : suffix === "pulls" ? "/mrs" : "");
  return { source, projectId: c.id, records, next: advance(c, hub, more, parents), skipped: data.length - records.length };
}

export async function historyPage(input: Input) {
  const parsed = historySource(input.source, input.instances);
  const agent = await sourceAgent(parsed);
  try { return await collectPage(input, agent, parsed); }
  catch { throw new Error("HISTORY_UNAVAILABLE"); }
  finally { await agent.destroy(); }
}
