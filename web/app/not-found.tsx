/**
 * [INPUT]: 未匹配的路径或资源。
 * [OUTPUT]: 统一、可返回工作区的缺失页。
 * [POS]: App Router 的 404 界面。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Link from "next/link";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  return <div className="mx-auto max-w-lg px-5 py-24 text-center">
    <p className="font-pixel text-7xl text-primary">404</p>
    <h1 className="my-5 text-xl">Resource unavailable</h1>
    <Button asChild><Link href="/">Back to workspace</Link></Button>
  </div>;
}
