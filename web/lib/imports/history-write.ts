/**
 * [INPUT]: 已验证的 Git 目标、绑定平台和实例的凭证引用、已提交的分页位置。
 * [OUTPUT]: 按页面恢复的协作历史、已核对映射和跳过数量。
 * [POS]: 原始记录仅留在当前批次。写入响应丢失时按外部 ID 安全重放。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { entries } from "@/lib/access/contracts";
import type { Access } from "./access";
import { historyPage } from "./history";
import { JobError, save, type Job } from "./jobs";
import { target } from "./policy";
import { sourceToken } from "./storage";

type RecordRow = Record<string, unknown>;
const key = (row: RecordRow) => JSON.stringify([row.kind, row.externalId, row.seq]);

function groups(records: RecordRow[]) {
  const result: RecordRow[][] = [];
  let size = 0;
  for (const record of records) {
    // 为 protobuf 标记和来源信息预留余量，服务端同时按真实编码长度检查。
    const bytes = Buffer.byteLength(JSON.stringify(record)) + 512;
    if (bytes > 1024 * 1024 - 1024) throw new JobError("history");
    if (!size || size + bytes > 1024 * 1024 - 1024 || result[result.length - 1].length === 100) {
      result.push([]);
      size = 0;
    }
    result[result.length - 1].push(record);
    size += bytes;
  }
  return result;
}
export async function migrate(access: Access, job: Job, check: () => void, signal: AbortSignal) {
  const { client, session, user } = access;
  const repo = job.repoId;
  const stop = () => { throw new JobError("history"); };
  if (job.historyEnded) return;
  save(user, job, { state: "history", historyStarted: job.historyStarted ?? Date.now() }, true);
  do {
    check();
    const page = await historyPage({ source: job.source, cursor: job.cursor,
      token: sourceToken(user, job.credentialId, job), signal, instances: [job] }).catch(stop);
    check();
    if (job.projectId && job.projectId !== page.projectId) stop();
    if (!job.projectId) save(user, job, { projectId: page.projectId }, true);
    let imported = 0, skipped = 0, mappings = 0;
    const source = page.source;
    for (const records of groups(page.records)) {
      check();
      await target(access, job);
      check();
      const result = await client.importHistory(session.token, { repo, source, records });
      imported += Number(result.imported);
      skipped += Number(result.skipped);
      const expected = entries(result, "mappings");
      const missing = new Set(expected.map(key));
      if (missing.size !== records.length) stop();
      let after = (expected.map(r => BigInt(String(r.seq))).reduce((a, b) => a < b ? a : b) - BigInt(1)).toString();
      while (missing.size) {
        check();
        const list = entries(await client.listHistoryMappings(session.token, { repo, source, after, limit: "100" }), "mappings");
        if (!list.length || BigInt(String(list[list.length - 1].seq)) <= BigInt(after)) stop();
        for (const row of list) if (row.source === source && missing.delete(key(row))) mappings++;
        after = String(list[list.length - 1].seq);
      }
    }
    check();
    save(user, job, { cursor: page.next, pages: (job.pages || 0) + 1, imported: job.imported + imported, skipped: job.skipped + skipped,
      excluded: job.excluded + page.skipped, mappings: job.mappings + mappings, historyEnded: page.next ? undefined : Date.now() }, true);
  } while (job.cursor);
}
