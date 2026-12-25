/**
 * [INPUT]: 已认证会话、全局资源、代码或符号查询、可选筛选项和分页游标。
 * [OUTPUT]: 脱敏的跨仓及目录搜索结果、统一资源和源码行链接、下一游标和索引状态。
 * [POS]: 全局搜索的显式 BFF 边界，不暴露任意 OpenGit RPC。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, pathPart, requireSession, requestClient, strictNonNegativeInt, upstreamFailure } from "@/lib/api/opengit";
import { projectResources, type SearchResource } from "@/lib/search/resources";
import { fixtureSymbols, projectSymbol } from "@/lib/search/symbols";
import { projectSearchHit } from "@/lib/opengit/contracts";
import { webDataMode } from "@/lib/opengit/data-source";
import { getRepoTree, getTreeRoot, type TreeDirectory, type TreeFile } from "@/lib/tree";
import { repos } from "@/lib/fixtures";
import { issueDescription, issuesForRepo } from "@/lib/issues";
import { mergeRequestsForRepo } from "@/lib/reviews";
import { releasesForRepo } from "@/lib/releases";
import { organizations as fixtureOrganizations, getMembers } from "@/lib/directory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_INT64 = BigInt("9223372036854775807");

function validText(value: string, max: number): boolean {
  return Buffer.byteLength(value, "utf8") <= max && !/[\u0000-\u001f\u007f]/.test(value);
}

function validPath(value: string): boolean {
  return !value || (validText(value, 4096) && value.split("/").every(part => part && part !== "." && part !== ".." && !part.toLowerCase().includes(".git")));
}

function displaySummary(value: string): string {
  return Array.from(value).slice(0, 512).join("");
}

type SearchQuery = { required: string[]; excluded: string[] };

function parseSearchQuery(input: string): SearchQuery | null {
  const required: string[] = [];
  const excluded: string[] = [];
  let token = "";
  let quoted = false;
  let exclude = false;
  const flush = () => {
    if (!token) return;
    (exclude ? excluded : required).push(token);
    token = "";
    exclude = false;
  };
  for (const character of input) {
    if (character === '"') quoted = !quoted;
    else if (character === "-" && !token && !quoted) exclude = true;
    else if (/\s/.test(character) && !quoted) flush();
    else token += character.toLocaleLowerCase();
  }
  if (quoted) return null;
  flush();
  return required.length ? { required, excluded } : null;
}

function matchesSearchQuery(input: string, haystack: string): boolean {
  const query = parseSearchQuery(input);
  if (!query) return false;
  const value = haystack.toLocaleLowerCase();
  return query.required.every(term => value.includes(term)) && query.excluded.every(term => !value.includes(term));
}

function hasStructuredQuery(input: string): boolean {
  return input.includes('"') || input.split(/\s+/).some(term => term.startsWith("-")) || input.trim().split(/\s+/).length > 1;
}

function splitRepo(value: string): [string, string] | null {
  const [owner, name, ...rest] = value.split("/");
  if (rest.length || !owner || !name || !pathPart(owner) || !pathPart(name)) return null;
  return [owner, name];
}

type FixtureHit = { repo: string; path: string; line: string; snippet: string; oid: string };
function searchScore(query: string, title: string, summary: string, kind: SearchResource["kind"], path = "", snippet = "", oid = ""): number {
  const terms = parseSearchQuery(query)?.required ?? [query.trim().toLocaleLowerCase()];
  const candidate = title.toLocaleLowerCase();
  const normalizedPath = path.toLocaleLowerCase();
  const normalizedSummary = summary.toLocaleLowerCase();
  const normalizedSnippet = snippet.toLocaleLowerCase();
  const normalizedOid = oid.toLocaleLowerCase();
  if (!terms.length || !terms[0]) return 0;
  return terms.reduce((score, term) => {
    if (kind === "code") {
      if (normalizedSnippet === term) score += 12;
      else if (normalizedSnippet.includes(term)) score += 10;
      if (normalizedPath === term) score += 8;
      else if (normalizedPath.startsWith(term)) score += 6;
      else if (normalizedPath.includes(term)) score += 4;
      return score;
    }
    if (candidate === term) score += 100;
    else if (candidate.startsWith(term)) score += 80;
    else if (candidate.includes(term)) score += 60;
    if (normalizedOid === term) score += 55;
    else if (normalizedOid.startsWith(term)) score += 35;
    else if (normalizedOid.includes(term)) score += 20;
    if (normalizedPath === term) score += 45;
    else if (normalizedPath.startsWith(term)) score += 30;
    else if (normalizedPath.includes(term)) score += 20;
    if (normalizedSummary.includes(term)) score += 20;
    if (normalizedSnippet !== normalizedSummary && normalizedSnippet.includes(term)) score += 10;
    return score;
  }, 0);
}

function compareResourceKeys(left: SearchResource, right: SearchResource): number {
  for (const [leftValue, rightValue] of [
    [left.kind, right.kind],
    [left.repo, right.repo],
    [left.path ?? "", right.path ?? ""],
  ]) {
    if (leftValue < rightValue) return -1;
    if (leftValue > rightValue) return 1;
  }
  const leftNumber = left.number && /^\d+$/.test(left.number) ? BigInt(left.number) : null;
  const rightNumber = right.number && /^\d+$/.test(right.number) ? BigInt(right.number) : null;
  if (leftNumber !== null && rightNumber !== null && leftNumber !== rightNumber) return leftNumber < rightNumber ? -1 : 1;
  for (const [leftValue, rightValue] of [
    [left.number ?? "", right.number ?? ""],
    [left.oid ?? "", right.oid ?? ""],
    [left.title, right.title],
  ]) {
    if (leftValue < rightValue) return -1;
    if (leftValue > rightValue) return 1;
  }
  return 0;
}

function rankResources(items: SearchResource[]): SearchResource[] {
  return items
    .map(item => ({ ...item, score: item.score ?? 0 }))
    .sort((left, right) => (right.score ?? 0) - (left.score ?? 0) || compareResourceKeys(left, right));
}

function directoryMatch(query: string, value: string): boolean {
  return matchesSearchQuery(query, value);
}

async function remoteDirectoryResources(request: Request, token: string, query: string, kinds: string[]): Promise<SearchResource[]> {
  const client = requestClient(request);
  const resources: SearchResource[] = [];
  const organizations = kinds.some(kind => kind === "organization" || kind === "user") ? await (async () => {
    const response = await client.listOrganizations(token, {});
    return Array.isArray(response.organizations) ? response.organizations : [];
  })() : [];
  for (const value of organizations) {
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    const name = String(item.name ?? "");
    const description = String(item.description ?? "");
    if (!name || !directoryMatch(query, `${name} ${description}`)) continue;
    resources.push({ kind: "organization", repo: name, title: name, summary: description, href: `/orgs/${encodeURIComponent(name)}` });
  }
  if (kinds.includes("user")) {
    const users = new Map<string, { display: string; organizations: string[] }>();
    await Promise.all(organizations.map(async value => {
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      const name = String(item.name ?? "");
      if (!name) return;
      const response = await client.listMembers(token, { name });
      const members = Array.isArray(response.members) ? response.members : [];
      for (const member of members) {
        if (!member || typeof member !== "object") continue;
        const row = member as Record<string, unknown>;
        const login = String(row.login ?? "");
        if (!login) continue;
        const current = users.get(login) ?? { display: String(row.display ?? login), organizations: [] };
        if (!current.organizations.includes(name)) current.organizations.push(name);
        users.set(login, current);
      }
    }));
    for (const [login, user] of users) {
      const summary = `${user.display} · ${user.organizations.join(", ")}`;
      if (!directoryMatch(query, `${login} ${summary}`)) continue;
      resources.push({ kind: "user", repo: login, title: `${user.display} (@${login})`, summary, href: `/users/${encodeURIComponent(login)}` });
    }
  }
  return resources;
}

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
        if (hasStructuredQuery(query) ? !matchesSearchQuery(query, line) : !line.includes(query)) continue;
        if (seen++ < after) continue;
        if (hits.length >= limit) return { hits, next: (after + BigInt(hits.length)).toString(), truncated: true, incomplete: false };
        hits.push({ repo: candidate.repo, path: entry.path, line: String(index + 1), snippet: line, oid: entry.file.oid });
      }
    }
  }
  return { hits, next: (after + BigInt(hits.length)).toString(), truncated: false, incomplete: false };
}

function fixtureResources(query: string, selectedRepos: string[], kinds: string[], revision: string, path: string, after: bigint, limit: number): { results: SearchResource[]; next: string; truncated: boolean; partial: boolean; indexLag: boolean } {
  const allowed = new Set(kinds.length ? kinds : ["repository", "code"]);
  const selected = selectedRepos.length ? repos.filter(repo => selectedRepos.includes(`${repo.owner}/${repo.name}`)) : repos;
  const resources: SearchResource[] = [];
  if (allowed.has("organization")) for (const organization of fixtureOrganizations) {
    if (!matchesSearchQuery(query, `${organization.name} ${organization.description}`)) continue;
    resources.push({ kind: "organization", repo: organization.name, title: organization.name, summary: organization.description, href: `/orgs/${encodeURIComponent(organization.name)}`, score: searchScore(query, organization.name, organization.description, "repository") });
  }
  if (allowed.has("user")) {
    const users = new Map<string, { display: string; organizations: string[] }>();
    for (const organization of fixtureOrganizations) for (const member of getMembers(organization.name) ?? []) {
      const current = users.get(member.login) ?? { display: member.display, organizations: [] };
      if (!current.organizations.includes(organization.name)) current.organizations.push(organization.name);
      users.set(member.login, current);
    }
    for (const [login, user] of users) {
      const summary = `${user.display} · ${user.organizations.join(", ")}`;
      if (!matchesSearchQuery(query, `${login} ${summary}`)) continue;
      resources.push({ kind: "user", repo: login, title: `${user.display} (@${login})`, summary, href: `/users/${encodeURIComponent(login)}`, score: searchScore(query, login, summary, "repository") });
    }
  }
  for (const repo of selected) {
    const name = `${repo.owner}/${repo.name}`;
    if (allowed.has("repository") && matchesSearchQuery(query, [name, repo.description, repo.language].join(" "))) {
      resources.push({ kind: "repository", repo: name, title: name, summary: repo.description, href: `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`, updated: repo.updated, score: searchScore(query, name, repo.description, "repository") });
    }
    if (allowed.has("issue")) for (const issue of issuesForRepo(name)) {
      const body = issueDescription(issue).body;
      if (!matchesSearchQuery(query, `${issue.title} ${issue.author} ${issue.labels.join(" ")} ${body}`)) continue;
      const summary = displaySummary(body);
      resources.push({ kind: "issue", repo: name, title: issue.title, summary, href: `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/issues/${issue.number}`, number: String(issue.number), updated: issue.updated, score: searchScore(query, issue.title, summary, "issue") });
    }
    if (allowed.has("merge_request")) for (const mr of mergeRequestsForRepo(name)) {
      if (!matchesSearchQuery(query, `${mr.title} ${mr.author} ${mr.source} ${mr.target} ${mr.description}`)) continue;
      const summary = displaySummary(mr.description);
      resources.push({ kind: "merge_request", repo: name, title: mr.title, summary, href: `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/pulls/${mr.number}`, number: String(mr.number), updated: mr.updated, score: searchScore(query, mr.title, summary, "merge_request") });
    }
  }
  if (allowed.has("release")) for (const repo of selected) for (const release of releasesForRepo(`${repo.owner}/${repo.name}`)) {
    if (!matchesSearchQuery(query, `${release.tag} ${release.title} ${release.body}`)) continue;
    const summary = displaySummary(release.body);
    resources.push({ kind: "release", repo: release.repo, title: release.title, summary, href: `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/releases/${release.key}`, oid: release.tag, score: searchScore(query, release.title, summary, "release", "", "", release.tag) });
  }
  if (allowed.has("code")) {
    const code = fixtureSearch(query, selectedRepos, revision, path, BigInt(0), Number.MAX_SAFE_INTEGER);
    resources.push(...code.hits.map(hit => {
      const [owner, name] = hit.repo.split("/", 2);
      const encodedPath = hit.path.split("/").map(encodeURIComponent).join("/");
      return {
        kind: "code",
        repo: hit.repo,
        title: `${hit.repo}/${hit.path}`,
        summary: `line ${hit.line}`,
        href: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/tree/${encodedPath}${revision ? `?ref=${encodeURIComponent(revision)}` : ""}#L${encodeURIComponent(hit.line)}`,
        path: hit.path,
        line: hit.line,
        snippet: hit.snippet,
        oid: hit.oid,
        score: searchScore(query, `${hit.repo}/${hit.path}`, "code", "code", hit.path, hit.snippet, hit.oid),
      } satisfies SearchResource;
    }));
  }
  const rankedMetadata = rankResources(resources.filter(item => item.kind !== "code"));
  const rankedCode = resources.filter(item => item.kind === "code");
  const ranked = [...rankedMetadata, ...rankedCode];
  const offset = after > BigInt(Number.MAX_SAFE_INTEGER) ? ranked.length : Number(after);
  const page = ranked.slice(offset, offset + limit);
  const next = (offset + page.length).toString();
  return { results: page, next, truncated: offset + page.length < ranked.length, partial: false, indexLag: false };
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const allowed = new Set(["query", "repo", "revision", "path", "after", "cursor", "limit", "kind", "name", "language", "symbolKind"]);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1 && key !== "repo" && key !== "kind") return jsonFailure(request, 400, "BAD_REQUEST", "Unknown or repeated query parameter.");
  }
  const query = url.searchParams.get("query") ?? "";
  const rawRepos = url.searchParams.getAll("repo");
  if (rawRepos.length > 200 || rawRepos.some(value => !splitRepo(value))) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository filter.");
  const revision = url.searchParams.get("revision") ?? "";
  const path = url.searchParams.get("path") ?? "";
  if (!validText(revision, 4096) || !validPath(path)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid revision or path filter.");
  const afterRaw = url.searchParams.get("after");
  const after = afterRaw === null ? "0" : strictNonNegativeInt(afterRaw);
  const cursor = url.searchParams.get("cursor") ?? "";
  const limitRaw = url.searchParams.get("limit");
  const limit = limitRaw === null ? "50" : strictNonNegativeInt(limitRaw);
  if (after === null || limit === null || BigInt(limit) < BigInt(1) || BigInt(limit) > BigInt(200)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid pagination.");

  const requestedKinds = url.searchParams.getAll("kind").filter(Boolean);
  const allowedKinds = new Set(["repository", "code", "issue", "mr", "merge_request", "release", "wiki", "snippet", "organization", "user", "symbol"]);
  if (requestedKinds.some(kind => !allowedKinds.has(kind))) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid search result kind.");
  const kinds = requestedKinds.map(kind => kind === "mr" ? "merge_request" : kind);
  if (kinds.includes("symbol") && kinds.length > 1) return jsonFailure(request, 400, "BAD_REQUEST", "Symbol search cannot be combined with resource kinds.");
  const symbolMode = kinds.length === 1 && kinds[0] === "symbol";
  const resourceMode = kinds.length > 0 && !symbolMode;
  const name = url.searchParams.get("name") ?? "";
  const language = url.searchParams.get("language") ?? "";
  const kind = url.searchParams.get("symbolKind") ?? "";
  if (!validText(query, 512) || !validText(cursor, 4096) || (cursor && afterRaw !== null)) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid search query or pagination.");
  }
  if (symbolMode) {
    if ((!query.trim() && !name.trim()) || !validText(name, 512) || !validText(language, 128) || !validText(kind, 128) || afterRaw !== null) {
      return jsonFailure(request, 400, "BAD_REQUEST", "Symbol search requires a name or query, valid filters and cursor pagination.");
    }
  } else {
    if (["name", "language", "symbolKind"].some(key => url.searchParams.has(key))) return jsonFailure(request, 400, "BAD_REQUEST", "Symbol filters require kind=symbol.");
    if (!parseSearchQuery(query)) return jsonFailure(request, 400, "BAD_REQUEST", "Search query must contain a required term and closed quoted phrases.");
  }
  const symbolFilters = { repos: rawRepos, query, name, kind, language, path, revision };

  if (webDataMode() === "fixtures") {
    if (symbolMode) {
      const result = fixtureSymbols(symbolFilters, cursor, Number(limit));
      if (!result) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid symbol cursor.");
      return jsonSuccess(request, result, 200, result.cursor ? { nextCursor: result.cursor } : undefined);
    }
    if (resourceMode) {
      const resourceAfter = cursor ? strictNonNegativeInt(cursor) : after;
      if (resourceAfter === null) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid pagination.");
      const result = fixtureResources(query, rawRepos, kinds, revision, path, BigInt(resourceAfter), Number(limit));
      return jsonSuccess(request, { ...result, cursor: result.next }, 200, result.next !== "0" ? { nextAfter: result.next, nextCursor: result.next } : undefined);
    }
    const result = fixtureSearch(query, rawRepos, revision, path, BigInt(after), Number(limit));
    return jsonSuccess(request, result, 200, result.next !== "0" ? { nextAfter: result.next } : undefined);
  }

  const session = await requireSession(request);
  if (!isSession(session)) return session;
  try {
    if (symbolMode) {
      const response = await requestClient(request).searchSymbols(session.token, { ...symbolFilters, cursor, limit }, request.headers.get("x-request-id") ?? undefined);
      const symbols = Array.isArray(response.symbols) ? response.symbols.map(projectSymbol) : [];
      const next = String(response.nextCursor ?? "");
      if (!validText(next, 4096) || Boolean(next) !== Boolean(response.truncated)) {
        return jsonFailure(request, 502, "UPSTREAM_UNAVAILABLE", "OpenGit returned an invalid symbol cursor.", true);
      }
      return jsonSuccess(request, {
        symbols, cursor: next, truncated: Boolean(response.truncated),
        indexLag: Boolean(response.indexLag), partial: Boolean(response.partial),
      }, 200, next ? { nextCursor: next } : undefined);
    }
    if (resourceMode) {
      const directoryKinds = kinds.filter(kind => kind === "organization" || kind === "user");
      const resourceKinds = kinds.filter(kind => kind !== "organization" && kind !== "user");
      const directory = directoryKinds.length && !cursor ? await remoteDirectoryResources(request, session.token, query, directoryKinds) : [];
      const response = resourceKinds.length ? await requestClient(request).searchResources(session.token, {
        query,
        kinds: resourceKinds,
        repos: rawRepos,
        revision,
        path,
        cursor,
        limit,
      }, request.headers.get("x-request-id") ?? undefined) : { results: [], truncated: false, nextCursor: "" };
      const page = projectResources(response, revision);
      if (directory.length) {
        const merged = rankResources([...directory, ...page.results]).slice(0, Number(limit));
        return jsonSuccess(request, { ...page, results: merged, cursor: "", next: "", truncated: false }, 200);
      }
      return jsonSuccess(request, page, 200, page.cursor ? { nextAfter: page.cursor, nextCursor: page.cursor } : undefined);
    }
    const response = await requestClient(request).searchCode(session.token, {
      repos: rawRepos,
      query,
      revision,
      path,
      cursor,
      after,
      limit,
    }, request.headers.get("x-request-id") ?? undefined);
    const rawHits = response && typeof response === "object" && Array.isArray(response.hits) ? response.hits : [];
    const hits = rawHits.map(projectSearchHit);
    const next = String(response && typeof response === "object" ? response.next ?? after : after);
    const nextCursor = String(response && typeof response === "object" ? response.nextCursor ?? response.next_cursor ?? "" : "");
    if (!/^\d+$/.test(next) || BigInt(next) > MAX_INT64 || BigInt(next) < BigInt(after)) return jsonFailure(request, 502, "UPSTREAM_UNAVAILABLE", "OpenGit returned an invalid search cursor.", true);
    return jsonSuccess(request, { hits, next, cursor: nextCursor, truncated: Boolean(response && typeof response === "object" && response.truncated), incomplete: Boolean(response && typeof response === "object" && response.incomplete) }, 200, BigInt(next) > 0 ? { nextAfter: next, ...(nextCursor ? { nextCursor } : {}) } : undefined);
  } catch (error) {
    return upstreamFailure(request, error);
  }
}
