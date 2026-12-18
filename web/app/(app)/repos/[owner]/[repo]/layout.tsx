/**
 * [INPUT]: owner、repo 路由段和子页面。
 * [OUTPUT]: 已匹配的仓库导航或 404。
 * [POS]: 仓库总览、源码、Issue、评审、发布和权限的共享布局。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { notFound } from "next/navigation";
import { RepoChrome } from "@/components/repository";
import { repos } from "@/lib/fixtures";

export default async function RepoLayout({ children, params }: {
  children: React.ReactNode;
  params: Promise<{ owner: string; repo: string }>;
}) {
  const { owner, repo: name } = await params;
  const repo = repos.find(item => item.owner === owner && item.name === name);
  if (!repo) notFound();
  return <RepoChrome repo={repo}>{children}</RepoChrome>;
}
