/**
 * [INPUT]: 未被显式页面匹配的根级路径和查询参数。
 * [OUTPUT]: GitHub 风格用户、组织和仓库别名的 308 canonical 重定向，未知路径返回 404。
 * [POS]: Web canonical 路由兼容层，不承载页面内容和权限逻辑。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { notFound, permanentRedirect } from "next/navigation";
import { resolveRouteAlias } from "@/lib/route-aliases";

type Props = {
  params: Promise<{ segments: string[] }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

function withQuery(path: string, query: Record<string, string | string[] | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (Array.isArray(value)) value.forEach(item => search.append(key, item));
    else if (value !== undefined) search.set(key, value);
  }
  const encoded = search.toString();
  return encoded ? `${path}?${encoded}` : path;
}

export default async function RouteAliasPage({ params, searchParams }: Props) {
  const { segments } = await params;
  const alias = await resolveRouteAlias(segments);
  if (!alias) notFound();
  permanentRedirect(withQuery(alias.path, await searchParams));
}
