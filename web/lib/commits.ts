/**
 * [INPUT]: 已授权的仓库、分支、路径、分页参数或完整提交及可选父提交 SHA。
 * [OUTPUT]: 关联平台账号的可续页历史摘要，以及校验身份与父子关系后的提交详情和补丁。
 * [POS]: 仓库历史的数据层，远端仅读本人会话的 ReadCode。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { fixtureHistory } from "./commit-fixtures";
import { isCommitOid } from "./commit-links";
import { parseCommitLog, readCode, type RemoteCommit, WebDataSourceError, webDataMode } from "./opengit/data-source";

export type CommitDetails = RemoteCommit & { parents: string[]; message: string; patch: string; truncated: boolean };

export async function readHistory(owner: string, repo: string, ref: string, path: string, page: number, pageSize = 30) {
  const skip = (page - 1) * pageSize;
  let commits: RemoteCommit[];
  let truncated = false;
  if (webDataMode() === "fixtures") {
    commits = fixtureHistory(owner, repo, ref)
      .filter(item => !path || item.paths.some(name => name === path || name.startsWith(path + "/")))
      .slice(skip, skip + pageSize + 1);
  } else {
    try {
      const result = await readCode(owner, repo, { action: "log", revision: ref, path, skip, limit: pageSize + 1 });
      commits = parseCommitLog(result);
      truncated = result.truncated;
    } catch (error) {
      if (!(error instanceof WebDataSourceError || error instanceof TypeError)) throw error;
      return { commits: [], more: false, truncated: false, unavailable: true };
    }
  }
  return { commits: commits.slice(0, pageSize), more: commits.length > pageSize, truncated, unavailable: false };
}

export async function readCommit(owner: string, repo: string, oid: string, parent?: string): Promise<CommitDetails | undefined> {
  if (!isCommitOid(oid) || (parent !== undefined && !isCommitOid(parent))) return;
  if (webDataMode() === "fixtures") {
    return fixtureHistory(owner, repo).find(item => item.oid === oid && (!parent || item.parents.includes(parent)));
  }
  try {
    const metadata = await readCode(owner, repo, { action: "commit", revision: oid });
    if (metadata.oid !== oid || metadata.truncated) return;
    const data = JSON.parse(Buffer.from(metadata.dataBase64, "base64").toString("utf8"));
    if (data?.oid !== oid || !Array.isArray(data.parents) || !data.parents.every(isCommitOid)
      || typeof data.author !== "string" || typeof data.summary !== "string" || typeof data.message !== "string"
      || typeof data.created !== "string" || !/^-?\d+$/.test(data.created) || (parent && !data.parents.includes(parent))) return;
    const diff = await readCode(owner, repo, { action: "commit-diff", revision: oid, base: parent });
    if (diff.oid !== oid) return;
    return { ...data, authorLogin: metadata.authorLogins?.[oid], patch: Buffer.from(diff.dataBase64, "base64").toString("utf8"), truncated: diff.truncated };
  } catch (error) {
    if (error instanceof WebDataSourceError && [400, 401, 403, 404, 412].includes(error.status)) return;
    throw error;
  }
}
