/**
 * [INPUT]: 当前会话、仓库路径和路径级 allow/deny 规则。
 * [OUTPUT]: 脱敏的路径规则列表或单条规则变更结果。
 * [POS]: 仓库权限设置中的细粒度路径授权 BFF。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess, noContent } from "@/lib/api/errors";
import { isSession, repoName, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { readMutation, requestId } from "@/lib/access/routes";
import { object, named } from "@/lib/access/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function pathRuleInput(value: unknown) {
  const input = object(value, ["pattern", "subject", "action", "effect", "priority", "remove"]);
  const subject = String(input?.subject || "*");
  if (!input || typeof input.pattern !== "string" || input.pattern.length < 1 || input.pattern.length > 4096 || (subject !== "*" && !named(subject.replace(/^team\//, ""))) || !["read", "write"].includes(String(input.action)) || !["allow", "deny"].includes(String(input.effect)) || typeof input.priority !== "string" || !/^-?\d{1,4}$/.test(input.priority) || Number(input.priority) < -1000 || Number(input.priority) > 1000 || (input.remove !== undefined && typeof input.remove !== "boolean")) return null;
  return { pattern: input.pattern, subject, action: input.action, effect: input.effect, priority: input.priority, remove: input.remove === true };
}

export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string }> }) {
  const { owner, name } = await context.params;
  const repo = repoName(owner, name);
  if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path.");
  try {
    const session = await requireSession(request);
    if (!isSession(session)) return session;
    const result = await requestClient(request).listPathRules(session.token, { repo }, requestId(request));
    return jsonSuccess(request, { rules: Array.isArray(result.rules) ? result.rules : [] });
  } catch (error) { return upstreamFailure(request, error); }
}

export async function PUT(request: Request, context: { params: Promise<{ owner: string; name: string }> }) {
  const parsed = await readMutation(request, pathRuleInput);
  if (parsed instanceof Response) return parsed;
  const { owner, name } = await context.params;
  const repo = repoName(owner, name);
  if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path.");
  try {
    const result = await requestClient(request).setPathRule(parsed.session.token, { repo, ...parsed.input }, requestId(request));
    return parsed.input.remove ? noContent(request) : jsonSuccess(request, { rule: result });
  } catch (error) { return upstreamFailure(request, error); }
}
