/**
 * [INPUT]: 登录指引的加载状态。
 * [OUTPUT]: 可播报的等待提示。
 * [POS]: 登录路由加载边界。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { PxlLoading } from "@/components/pxlkit";

export default function Loading() {
  return <div className="grid min-h-screen place-items-center"><PxlLoading label="Loading OpenGit…" /></div>;
}
