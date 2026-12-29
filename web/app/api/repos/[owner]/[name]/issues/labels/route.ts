/**
 * [INPUT]: 当前会话、仓库路径、同源校验和议题标签字段。
 * [OUTPUT]: 仓库标签列表、创建及更新颜色和描述、按名称删除后的可见标签列表。
 * [POS]: 仓库议题 BFF，读写复用 ListMetadata 和 PutLabel，保留上游的使用中删除保护。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, repoName, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure } from "@/lib/api/security";
import { objectBody } from "@/lib/api/validation";
import { labelColor, projectLabels } from "@/lib/issues/labels";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ owner: string; name: string }> };

export async function GET(request: Request, context: Context) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const { owner, name } = await context.params;
  const repo = repoName(owner, name);
  if (!repo || new URL(request.url).search) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid label query.");
  try {
    const metadata = await requestClient(request).listMetadata(session.token, { repo }, request.headers.get("x-request-id") ?? undefined);
    return jsonSuccess(request, { labels: projectLabels(metadata) });
  } catch (error) { return upstreamFailure(request, error); }
}

async function mutate(request: Request, context: Context, method: "POST" | "PATCH" | "DELETE") {
  const csrf = await csrfFailure(request);
  if (csrf) return csrf;
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const { owner, name } = await context.params;
  const path = repoName(owner, name);
  const invalid = () => jsonFailure(request, 400, "BAD_REQUEST", "Invalid label request.");
  if (!path || new URL(request.url).search || request.headers.has("idempotency-key")) return invalid();
  const remove = method === "DELETE";
  const body = await objectBody(request, remove ? ["name"] : ["name", "color", "description"]);
  if (body instanceof Response) return body;
  if (typeof body.name !== "string" || !body.name.trim() || /\p{Cc}/u.test(body.name)) return invalid();
  const key = method === "POST" ? body.name.trim() : body.name;
  const color = labelColor(body.color);
  if (method === "POST" && key.length > 128) return invalid();
  if (!remove && !color) return invalid();
  if (body.description !== undefined && (typeof body.description !== "string" || body.description.length > 512 || /\p{Cc}/u.test(body.description))) return invalid();

  try {
    const client = requestClient(request);
    const id = request.headers.get("x-request-id") ?? undefined;
    const repository = await client.getRepository(session.token, { repo: path }, id);
    if (repository.archived !== false || !["2", "3", "4", "5"].includes(String(repository.role))) {
      return jsonFailure(request, 403, "FORBIDDEN", "Label changes are not allowed.");
    }
    const repo = repository.id;
    if (typeof repo !== "string" || !repo) throw new Error("Invalid repository identity.");
    // PutLabel 按名称写入，先区分新建与编辑。后续调用都使用同一仓库 ID。
    const labels = projectLabels(await client.listMetadata(session.token, { repo }, id));
    const previous = labels.find(label => label.name === key);
    if (method === "POST" && previous) return jsonFailure(request, 409, "CONFLICT", "Label already exists.");
    if (method !== "POST" && !previous) return jsonFailure(request, 404, "NOT_FOUND", "Label not found.");
    const description = body.description ?? previous?.description ?? "";
    await client.putLabel(session.token, { repo, name: key, remove, color, description, expectedExists: method !== "POST" }, id);
    const updated = projectLabels(await client.listMetadata(session.token, { repo }, id));
    return jsonSuccess(request, { labels: updated }, method === "POST" ? 201 : 200);
  } catch (error) { return upstreamFailure(request, error); }
}

export function POST(request: Request, context: Context) { return mutate(request, context, "POST"); }
export function PATCH(request: Request, context: Context) { return mutate(request, context, "PATCH"); }
export function DELETE(request: Request, context: Context) { return mutate(request, context, "DELETE"); }
