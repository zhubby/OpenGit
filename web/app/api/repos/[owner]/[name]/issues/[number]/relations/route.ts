/**
 * [INPUT]: 已认证 Issue 关联查询或 subtask/depends-on/related 关系变更。
 * [OUTPUT]: 可见关系列表或关系写入回执。
 * [POS]: Issue 关系 BFF，写入前确认目标工作项为 Issue，最终权限由 Rust 核心复核。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { projectIssueRelations } from "@/lib/issues/comments";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { csrfFailure, readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
import { isSession, positiveInt, repoName, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Params = { owner: string; name: string; number: string };
function pathParams(owner: string, name: string, number: string) { const parsed = positiveInt(number); return /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(owner) && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(name) && parsed ? parsed : null; }
async function checked(request: Request, token: string, repo: string, number: string) { const client = requestClient(request); const item = await client.getItem(token, { repo, number }, request.headers.get("x-request-id") ?? undefined); if (item.kind !== "issue") return { response: jsonFailure(request, 404, "NOT_FOUND", "Issue not found.") } as const; return { client, id: request.headers.get("x-request-id") ?? undefined } as const; }
export async function GET(request: Request, context: { params: Promise<Params> }) {
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name, number } = await context.params; const itemNumber = pathParams(owner, name, number); const repo = repoName(owner, name); if (!itemNumber || !repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid issue path.");
  try {
    const value = await checked(request, session.token, repo, itemNumber); if ("response" in value) return value.response;
    const [relations, repository] = await Promise.all([value.client.listRelations(session.token, { repo, number: itemNumber }, value.id), value.client.getRepository(session.token, { repo }, value.id)]);
    const projectedRelations = projectIssueRelations(relations, String(repository.id ?? ""), itemNumber);
    const repositoryIds = [...new Set(projectedRelations.flatMap(row => [row.repo, row.target]).filter(Boolean))];
    const repositoryPaths = new Map<string, string>();
    await Promise.all(repositoryIds.map(async id => {
      try { const peer = await value.client.getRepository(session.token, { repo: id }, value.id); repositoryPaths.set(id, `${String(peer.owner ?? "")}/${String(peer.name ?? "")}`); } catch { /* relation visibility was already filtered by the core */ }
    }));
    return jsonSuccess(request, { relations: projectedRelations.map(row => ({ ...row, repoPath: repositoryPaths.get(row.repo), targetPath: repositoryPaths.get(row.target) })) });
  } catch (error) { return upstreamFailure(request, error); }
}
async function change(request: Request, context: { params: Promise<Params> }, remove: boolean) {
  const csrf = await csrfFailure(request); if (csrf) return csrf;
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name, number } = await context.params; const itemNumber = pathParams(owner, name, number); const repo = `${owner}/${name}`; if (!itemNumber) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid issue path.");
  let raw: unknown; try { raw = await readJsonBody(request); } catch (error) { if (error instanceof RequestBodyTooLargeError) return jsonFailure(request, 413, "BAD_REQUEST", error.message); return jsonFailure(request, 400, "BAD_REQUEST", "The request body must be JSON."); }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid relation body.");
  const body = raw as Record<string, unknown>; const relation = body.relation; const target = body.target ?? ""; const other = body.other;
  const sourceRepo = body.sourceRepo ?? repo; const sourceNumber = body.sourceNumber ?? itemNumber;
  if (Object.keys(body).some(key => !["relation", "target", "other", "sourceRepo", "sourceNumber"].includes(key))
    || !new Set(["subtask", "depends-on", "related"]).has(String(relation)) || typeof target !== "string" || target.length > 256
    || typeof other !== "string" || !positiveInt(other) || typeof sourceRepo !== "string" || sourceRepo.length > 256
    || typeof sourceNumber !== "string" || !positiveInt(sourceNumber)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid relation body.");
  try {
    const value = await checked(request, session.token, repo, itemNumber); if ("response" in value) return value.response;
    const sourceRepository = await value.client.getRepository(session.token, { repo }, value.id);
    const currentRepoId = String(sourceRepository.id ?? "");
    if (remove) {
      const current = await value.client.listRelations(session.token, { repo, number: itemNumber }, value.id);
      const matches = Array.isArray(current.relations) && current.relations.some((entry) => String(entry.repo) === sourceRepo && String(entry.number) === sourceNumber && String(entry.target) === (target || currentRepoId) && String(entry.other) === other && String(entry.relation) === relation);
      if (!matches) return jsonFailure(request, 404, "NOT_FOUND", "Issue relation not found.");
    }
    await value.client.setRelation(session.token, { repo: sourceRepo, number: sourceNumber, relation, target, other, remove }, value.id);
    return jsonSuccess(request, { changed: true });
  } catch (error) { return upstreamFailure(request, error); }
}
export async function POST(request: Request, context: { params: Promise<Params> }) { return change(request, context, false); }
export async function DELETE(request: Request, context: { params: Promise<Params> }) { return change(request, context, true); }
