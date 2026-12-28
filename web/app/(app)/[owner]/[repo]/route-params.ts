/**
 * [INPUT]: 仓库页面的动态路径参数。
 * [OUTPUT]: 仅接受正式短路径，向数据层传递真实名称并保留深层参数。
 * [POS]: 仓库布局、页面和标题并行执行时，各自先验证路径再读取数据。
 * [PROTOCOL]: 修改后核对路由规范和 web/AGENTS.md。
 */
import { notFound } from "next/navigation";
import { parseOwnerSegment } from "@/lib/resource-routes";

export async function repositoryParams<T extends { owner: string; repo: string }>(params: Promise<T>) {
  const values = await params;
  const owner = parseOwnerSegment(values.owner, values.repo);
  if (!owner) notFound();
  return { ...values, owner };
}
