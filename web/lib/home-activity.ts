/**
 * [INPUT]: 当前账号可见的仓库、事件及按权限读取的工作项、评论、提交和发布。
 * [OUTPUT]: 按全局事件 ID 倒排的五条主页活动，在当前请求内合并同一工作项读取，附资源短链接和有界纯文本摘要。
 * [POS]: 仅服务端使用。原始 detail、推送选项、访问规则和完整正文不进入页面。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { releaseHref, repositoryPath } from "@/lib/resource-routes";
import { status } from "@grpc/grpc-js";
import { projectEvent, type RpcValue } from "@/lib/api/opengit";
import { commitHref, isCommitOid } from "@/lib/commit-links";
import type { Event, Repo } from "@/lib/fixtures";
import { OpenGitGrpcError, type ReadonlyOpenGitClient } from "@/lib/opengit/grpc";

export const HOME_ACTIVITY_LIMIT = 5;

export type ActivityItem = Event & {
  href: string;
  kind: "issue" | "mr" | "comment" | "push" | "release" | "repository";
  title?: string;
  excerpt?: string;
  reference?: string;
  oid?: string;
  change?: "created" | "updated" | "deleted";
  refType?: "heads" | "tags" | "notes";
  verdict?: "approve" | "changes" | "comment";
};

type ActivityClient = Pick<ReadonlyOpenGitClient, "listEvents" | "getItem" | "listCommentPage" | "readCode" | "getRelease">;
type Candidate = Event & { repoId: string; detail: string };

export function latestActivities<T extends { id: string }>(events: T[]): T[] {
  return events.sort((a, b) => a.id === b.id ? 0 : BigInt(a.id) > BigInt(b.id) ? -1 : 1).slice(0, HOME_ACTIVITY_LIMIT);
}

function summary(value: unknown, length = 140) {
  if (typeof value !== "string") return;
  const text = value.replace(/\s+/gu, " ").trim();
  if (!text) return;
  const chars = Array.from(text);
  return chars.length > length ? chars.slice(0, length).join("") + "…" : text;
}

export async function repositoryActivity(client: ActivityClient, token: string, repo: Repo): Promise<Candidate[]> {
  if (!repo.id) return [];
  try {
    const result = await client.listEvents(token, { repo: repo.id, latest: true, limit: String(HOME_ACTIVITY_LIMIT) });
    if (!Array.isArray(result.events)) return [];
    return result.events.flatMap((raw: RpcValue) => {
      const row = projectEvent(raw);
      if (row.repo !== repo.id || row.id === "0") return [];
      return [{
        repoId: row.repo,
        ...row, repo: repo.owner + "/" + repo.name, number: row.number === "0" ? undefined : row.number,
        detail: typeof raw.detail === "string" ? raw.detail : "",
      }];
    });
  } catch (error) {
    if (error instanceof OpenGitGrpcError && [status.PERMISSION_DENIED, status.NOT_FOUND].includes(error.code)) return [];
    throw error;
  }
}

function refChange(detail: string) {
  if (detail.length > 2048) return;
  try {
    const value = JSON.parse(detail);
    const match = typeof value?.key === "string" && /^refs\/([^/]+)\/([^\s\p{Cc}]{1,512})$/u.exec(value.key);
    if (!match || !isCommitOid(value.old) || !isCommitOid(value.new)) return;
    const change = /^0+$/.test(value.new) ? "deleted" : /^0+$/.test(value.old) ? "created" : "updated";
    const type = match[1];
    if (type !== "heads" && type !== "tags" && type !== "notes") return;
    return { type, ref: match[2], oid: value.new, change } as const;
  } catch { return; }
}

async function describe(client: ActivityClient, token: string, { repoId: repo, detail, ...event }: Candidate, items: Map<string, Promise<RpcValue>>): Promise<ActivityItem> {
  const root = repositoryPath(event.repo);
  const item: ActivityItem = { ...event, kind: "repository", href: root };
  const { action, number } = event;
  try {
    if (number) {
      const key = `${repo}/${number}`;
      const read = items.get(key) ?? client.getItem(token, { repo, number });
      items.set(key, read);
      const record = await read;
      if (record.kind !== "mr" && record.kind !== "issue") return item;
      const mr = record.kind === "mr";
      item.kind = action === "comment" ? "comment" : record.kind;
      item.href = root + (mr ? "/pulls/" : "/issues/") + number;
      item.reference = (mr ? "!" : "#") + number;
      item.title = summary(record.title);
      if (action === "review" && (detail === "approve" || detail === "changes" || detail === "comment")) item.verdict = detail;
      if (action === "comment" && /^[1-9]\d{0,18}$/.test(detail)) {
        // 评论可能已编辑，按精确 ID 取当前版本，不能用最新一条代替。
        const page = await client.listCommentPage(token, { repo, number, after: String(BigInt(detail) - BigInt(1)), limit: "1" });
        const comment = Array.isArray(page.comments) && page.comments[0];
        if (comment?.id === detail && comment.author === event.actor) item.excerpt = summary(comment.body);
      } else if (mr && record.head && record.base) {
        item.excerpt = summary(String(record.head) + " → " + String(record.base));
      } else if (action === "issue.created") {
        item.excerpt = summary(record.body);
      }
    } else if (action === "push") {
      item.kind = "push";
      const change = refChange(detail);
      if (!change) return item;
      item.change = change.change;
      item.refType = change.type;
      item.reference = change.ref;
      if (change.change === "deleted" || change.type !== "heads") return item;
      const result = await client.readCode(token, { repo, action: "commit", revision: change.oid });
      if (result.oid !== change.oid || result.truncated || !(result.data instanceof Uint8Array)) return item;
      const commit = JSON.parse(Buffer.from(result.data).toString("utf8"));
      if (commit?.oid !== change.oid) return item;
      const [owner, name] = event.repo.split("/");
      item.href = commitHref(owner, name, change.oid, change.ref);
      item.oid = change.oid;
      item.title = summary(commit.summary);
    } else if (action === "release" && detail && detail.length <= 512) {
      item.kind = "release";
      item.href = root + "/releases";
      const release = await client.getRelease(token, { repo, tag: detail });
      if (release.draft === false && release.tag === detail) {
        item.reference = detail;
        item.href = releaseHref(event.repo, detail);
        if (release.name !== detail) item.title = summary(release.name);
      }
    }
  } catch (error) {
    // 资源可能已删除、提交不可达或受路径权限限制，只保留已授权的事件摘要。
    if (!(error instanceof OpenGitGrpcError || error instanceof SyntaxError)) throw error;
  }
  return item;
}

export async function describeActivities(client: ActivityClient, token: string, candidates: Candidate[]) {
  const items = new Map<string, Promise<RpcValue>>();
  return Promise.all(latestActivities(candidates).map(candidate => describe(client, token, candidate, items)));
}
