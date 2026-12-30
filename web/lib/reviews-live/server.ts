/**
 * [INPUT]: 服务端会话 Cookie 和固定 MR BFF 路径。
 * [OUTPUT]: 真实 MR SSR 数据，鉴权失败跳转或隐藏资源。
 * [POS]: MR 页面读取边界，网络故障不会回退演示内容。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { secureCookies } from "@/lib/auth/session";
export async function readMergeData<T>(path: string): Promise<T> {
  const origin = process.env.OPENGIT_WEB_API_ORIGIN?.trim() || process.env.WEB_ORIGIN?.trim();
  if (!origin) throw new Error("Web origin is unavailable.");
  const name = secureCookies() ? "__Host-opengit_session" : "opengit_session";
  const session = (await cookies()).get(name)?.value;
  if (!session) redirect("/login");
  const response = await fetch(new URL(path, origin), { headers: { cookie: `${name}=${encodeURIComponent(session)}` }, cache: "no-store" });
  if (response.status === 401) redirect("/login");
  if ([403, 404].includes(response.status)) notFound();
  if (!response.ok) throw new Error("Merge request data is unavailable.");
  return (await response.json()).data as T;
}
