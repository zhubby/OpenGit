/**
 * [INPUT]: 当前实例会话、手册相对路径和随 Web 镜像发布的 mdBook 产物。
 * [OUTPUT]: 所有已登录用户可读的章节、搜索索引与静态资源，逐请求复核身份。
 * [POS]: /docs 只读取构建好的手册，部署记录和索引不进入 public 或共享缓存。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { liveProfile } from "@/lib/admin/access";
import { isSession, requireSession, upstreamFailure } from "@/lib/api/opengit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
};
const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".eot": "application/vnd.ms-fontobject",
  ".txt": "text/plain; charset=utf-8",
};

function redirect(location: string) {
  return new Response(null, { status: 307, headers: { ...headers, location } });
}

export async function GET(request: Request, context: { params: Promise<{ path?: string[] }> }) {
  const session = await requireSession(request);
  const { path = [] } = await context.params;
  const name = path.at(-1);
  const needsLogin = (failure: Response) => failure.status === 401 && (!name || name.endsWith(".html"))
    ? redirect("/login") : failure;
  if (!isSession(session)) return needsLogin(session);
  try {
    await liveProfile(session, request.headers.get("x-request-id") ?? undefined);
  } catch (error) { return needsLogin(upstreamFailure(request, error)); }
  if (!name) return redirect("/docs/index.html");

  const type = types[extname(name)];
  if (!type || !path.every(part => /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(part))) {
    return new Response(null, { status: 404, headers });
  }
  const root = process.env.OPENGIT_HANDBOOK_DIR || "../target/mdbook";
  try {
    const contents = await readFile(/* turbopackIgnore: true */ join(root, ...path));
    return new Response(new Uint8Array(contents), { headers: { ...headers, "Content-Type": type } });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTDIR" && code !== "ENAMETOOLONG") throw error;
    return new Response(null, { status: 404, headers });
  }
}
