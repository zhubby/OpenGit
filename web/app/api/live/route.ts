/**
 * [INPUT]: 匿名 HTTP 存活检查。
 * [OUTPUT]: 只检查 Web 进程的成功响应，不读取 OpenGit 或会话存储。
 * [POS]: Kubernetes 启动与存活边界，上游不可用时仍保持健康。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonSuccess } from "@/lib/api/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return jsonSuccess(request, { live: true });
}
