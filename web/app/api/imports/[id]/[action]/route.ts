/**
 * [INPUT]: 当前会话和固定导入路径。
 * [OUTPUT]: 本人任务查询或同源写入响应。
 * [POS]: Web 仓库迁入路由，仅向固定处理器传递已声明参数。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { imports } from "@/lib/imports/api";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request, context: { params: Promise<{ id: string; action: string }> }) {
  const { id, action } = await context.params;
  return imports(request, id, action);
}
