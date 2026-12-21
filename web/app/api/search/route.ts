/**
 * [INPUT]: 已认证会话、代码短语、可选仓库/引用/路径和全局分页游标。
 * [OUTPUT]: 脱敏的跨仓代码命中、下一游标和扫描完整性标记。
 * [POS]: 工作区代码搜索的显式 BFF 边界，不暴露任意 OpenGit RPC。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, pathPart, requireSession, requestClient, strictNonNegativeInt, upstreamFailure } from "@/lib/api/opengit";
import { projectSearchHit } from "@/lib/opengit/contracts";
import { webDataMode } from "@/lib/opengit/data-source";
import { getRepoTree, getTreeRoot, type TreeDirectory, type TreeFile } from "@/lib/tree";
import { repos } from "@/lib/fixtures";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_INT64 = BigInt("9223372036854775807");

function validText(value: string, max: number): boolean {
  return Buffer.byteLength(value, "utf8") <= max && !/[\u0000-\u001f\u007f]/.test(value);
}

function validPath(value: string): boolean {
  return !value || (validText(value, 4096) && value.split("/").every(part => part && part !== "." && part !== ".." && !part.toLowerCase().includes(".git")));
}

function splitRepo(value: string): [string, string] | null {
  const [owner, name, ...rest] = value.split("/");
  if (rest.length || !owner || !name || !pathPart(owner) || !pathPart(name)) return null;
  return [owner, name];
}

type FixtureHit = { repo: string; path: string; line: string; snippet: string; oid: string };

function fixtureFiles(node: TreeDirectory, prefix = ""): Array<{ path: string; file: TreeFile }> {
  const files: Array<{ path: string; file: TreeFile }> = [];
  for (const [name, child] of Object.entries(node.entries)) {
    const path = `${prefix}${name}`;
    if (child.kind === "file") files.push({ path, file: child });
    else files.push(...fixtureFiles(child, `${path}/`));
  }
  return files;
}

function fixtureSearch(query: string, selectedRepos: string[], revision: string, path: string, after: bigint, limit: number): { hits: FixtureHit[]; next: string; truncated: boolean; incomplete: boolean } {
  const candidates = (selectedRepos.length ? repos.filter(repo => selectedRepos.includes(`${repo.owner}/${repo.name}`)) : repos)
    .flatMap(repo => {
      const ref = revision || repo.branch;
      const tree = getRepoTree(repo.owner, repo.name);
      const root = tree && getTreeRoot(tree, ref);
      return root ? [{ repo: `${repo.owner}/${repo.name}`, root, ref }] : [];
    });
  const hits: FixtureHit[] = [];
  let seen = BigInt(0);
  for (const candidate of candidates) {
    for (const entry of fixtureFiles(candidate.root)) {
      if (path && !entry.path.startsWith(`${path}/`) && entry.path !== path) continue;
      for (let index = 0; index < entry.file.lines.length; index += 1) {
        const line = entry.file.lines[index];
        if (!line.includes(query)) continue;
        if (seen++ < after) continue;
        if (hits.length >= limit) return { hits, next: (after + BigInt(hits.length)).toString(), truncated: true, incomplete: false };
        hits.push({ repo: candidate.repo, path: entry.path, line: String(index + 1), snippet: line, oid: entry.file.oid });
      }
    }
  }
  return { hits, next: (after + BigInt(hits.length)).toString(), truncated: false, incomplete: false };
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const allowed = new Set(["query", "repo", "revision", "path", "after", "limit"]);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1 && key !== "repo") return jsonFailure(request, 400, "BAD_REQUEST", "Unknown or repeated query parameter.");
  }
  const query = url.searchParams.get("query") ?? "";
  if (!query || !validText(query, 512)) return jsonFailure(request, 400, "BAD_REQUEST", "A valid search query is required.");
  const rawRepos = url.searchParams.getAll("repo");
  if (rawRepos.length > 200 || rawRepos.some(value => !splitRepo(value))) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository filter.");
  const revision = url.searchParams.get("revision") ?? "";
  const path = url.searchParams.get("path") ?? "";
  if (!validText(revision, 4096) || !validPath(path)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid revision or path filter.");
  const afterRaw = url.searchParams.get("after");
  const after = afterRaw === null ? "0" : strictNonNegativeInt(afterRaw);
  const limitRaw = url.searchParams.get("limit");
  const limit = limitRaw === null ? "50" : strictNonNegativeInt(limitRaw);
  if (after === null || limit === null || BigInt(limit) < BigInt(1) || BigInt(limit) > BigInt(200)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid pagination.");

  if (webDataMode() === "fixtures") {
    const result = fixtureSearch(query, rawRepos, revision, path, BigInt(after), Number(limit));
    return jsonSuccess(request, result, 200, result.next !== "0" ? { nextAfter: result.next } : undefined);
  }

  const session = await requireSession(request);
  if (!isSession(session)) return session;
  try {
    const response = await requestClient(request).searchCode(session.token, {
      repos: rawRepos,
      query,
      revision,
      path,
      after,
      limit,
    }, request.headers.get("x-request-id") ?? undefined);
    const rawHits = response && typeof response === "object" && Array.isArray(response.hits) ? response.hits : [];
    const hits = rawHits.map(projectSearchHit);
    const next = String(response && typeof response === "object" ? response.next ?? after : after);
    if (!/^\d+$/.test(next) || BigInt(next) > MAX_INT64 || BigInt(next) < BigInt(after)) return jsonFailure(request, 502, "UPSTREAM_UNAVAILABLE", "OpenGit returned an invalid search cursor.", true);
    return jsonSuccess(request, { hits, next, truncated: Boolean(response && typeof response === "object" && response.truncated), incomplete: Boolean(response && typeof response === "object" && response.incomplete) }, 200, BigInt(next) > 0 ? { nextAfter: next } : undefined);
  } catch (error) {
    return upstreamFailure(request, error);
  }
}
