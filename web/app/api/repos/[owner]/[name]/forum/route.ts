/**
 * [INPUT]: 按状态、分类、关键词与游标查询讨论区，或写入分类和主题。
 * [OUTPUT]: 讨论分类、主题列表或新主题。
 * [POS]: Forum categories/topics 固定 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, repoName, requireSession, requestClient, strictNonNegativeInt, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody } from "@/lib/api/security";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string }> }) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const { owner, name } = await context.params;
  const repo = repoName(owner, name);
  if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path.");
  const query = new URL(request.url).searchParams;
  const state = query.get("state") ?? "all";
  const after = strictNonNegativeInt(query.get("after") ?? "0");
  const limit = strictNonNegativeInt(query.get("limit") ?? "50");
  if (!["all", "open", "closed"].includes(state) || !after || !limit) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid forum query.");
  }
  try {
    const client = requestClient(request);
    if (query.get("topic")) return jsonSuccess(request, {
      topic: await client.getForumTopic(session.token, { repo, id: query.get("topic") }),
    });
    const [categories, topics] = await Promise.all([
      client.listForumCategories(session.token, { repo }),
      client.listForumTopics(session.token, {
        repo, category: query.get("category") ?? "", query: query.get("q") ?? "", after, limit,
        ...(state === "all" ? {} : { closed: state === "closed" }),
      }),
    ]);
    return jsonSuccess(request, {
      categories: Array.isArray(categories.categories) ? categories.categories : [],
      topics: Array.isArray(topics.topics) ? topics.topics : [],
    });
  } catch (error) { return upstreamFailure(request, error); }
}

export async function POST(request: Request, context: { params: Promise<{ owner: string; name: string }> }) { const csrf = await csrfFailure(request); if (csrf) return csrf; const session = await requireSession(request); if (!isSession(session)) return session; const { owner, name } = await context.params; const repo = repoName(owner, name); if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path."); let value: unknown; try { value = await readJsonBody(request, 100_000); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Invalid forum body."); } const body = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; try { const client = requestClient(request); if (body.type === "category" && typeof body.name === "string") return jsonSuccess(request, { category: await client.createForumCategory(session.token, { repo, name: body.name }, request.headers.get("x-request-id") ?? undefined) }, 201); if (body.type === "topic" && typeof body.category === "string" && typeof body.title === "string" && typeof body.body === "string") return jsonSuccess(request, { topic: await client.createForumTopic(session.token, { repo, category: body.category, title: body.title, body: body.body }, request.headers.get("x-request-id") ?? undefined) }, 201); return jsonFailure(request, 400, "BAD_REQUEST", "Invalid forum body."); } catch (error) { return upstreamFailure(request, error); } }
