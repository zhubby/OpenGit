/**
 * [INPUT]: 匿名 HTTP 就绪检查、Web 启动配置快照及 Web/OpenGit 私有配置。
 * [OUTPUT]: 脱敏就绪响应，或固定的可重试失败。
 * [POS]: Kubernetes 流量准入边界，上游失败时摘除流量。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { ensureWebDeployment } from "@/lib/admin/web-deployment";
import { checkSessionStore } from "@/lib/auth/session";
import { requestClient } from "@/lib/api/opengit";
import { readOpenGitConfig } from "@/lib/opengit/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!readOpenGitConfig()) return jsonFailure(request, 503, "CONFIG_MISSING", "Web readiness is unavailable.", true);
  if (!checkSessionStore() || !ensureWebDeployment()) return jsonFailure(request, 503, "UPSTREAM_UNAVAILABLE", "Web readiness is unavailable.", true);
  try {
    const health = await requestClient(request).health(request.headers.get("x-request-id") ?? undefined);
    const expected = process.env.OPENGIT_COMPATIBLE_VERSION?.trim();
    const compatible = !expected || String(health.version ?? "") === expected;
    if (!health.ready || !compatible) return jsonFailure(request, 503, "UPSTREAM_UNAVAILABLE", "Web readiness is unavailable.", true);
    return jsonSuccess(request, { ready: true, checks: { session: true, opengit: true } });
  } catch {
    return jsonFailure(request, 503, "UPSTREAM_UNAVAILABLE", "Web readiness is unavailable.", true);
  }
}
