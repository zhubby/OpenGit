/**
 * [INPUT]: 服务端会话 Cookie 和固定 MR BFF 路径。
 * [OUTPUT]: 真实 MR SSR 数据及分页元数据，鉴权失败跳转或隐藏资源。
 * [POS]: MR 页面读取边界，网络故障不会回退演示内容。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { secureCookies } from "@/lib/auth/session";
import { readFailure } from "@/lib/api/browser-write";
import { WebDataSourceError } from "@/lib/opengit/data-source";

export async function readMergeData<T>(path: string): Promise<T> {
  return (await readMergePage<{ data: T }>(path)).data;
}
export async function readMergePage<T>(path: string): Promise<T> {
  const origin = process.env.OPENGIT_WEB_API_ORIGIN?.trim() || process.env.WEB_ORIGIN?.trim();
  if (!origin) throw new WebDataSourceError("Web origin is unavailable.");
  const name = secureCookies() ? "__Host-opengit_session" : "opengit_session";
  const session = (await cookies()).get(name)?.value;
  if (!session) redirect("/login");
  const response = await fetch(new URL(path, origin), { headers: { cookie: `${name}=${encodeURIComponent(session)}` }, cache: "no-store" })
    .catch(() => { throw new WebDataSourceError("BFF connection failed."); });
  if (response.status === 401) redirect("/login");
  if ([403, 404].includes(response.status)) notFound();
  if (!response.ok) throw new WebDataSourceError("Merge request data is unavailable.", response.status, await readFailure(response));
  const body = await response.json().catch(() => null);
  if (!body || typeof body !== "object" || !("data" in body)) throw new WebDataSourceError("Invalid merge request response.", 502);
  return body as T;
}
