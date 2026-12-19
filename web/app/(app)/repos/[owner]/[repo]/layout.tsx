/**
 * [INPUT]: Repository path segments and child page.
 * [OUTPUT]: Navigation chrome for a visible repository.
 * [POS]: Shared repository layout backed by the configured Web data source.
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { notFound } from "next/navigation";
import { RepoChrome } from "@/components/repository";
import { readIssues, readRepository } from "@/lib/opengit/data-source";

export default async function RepoLayout({ children, params }: { children: React.ReactNode; params: Promise<{ owner: string; repo: string }> }) {
  const { owner, repo: name } = await params;
  const repo = await readRepository(owner, name);
  if (!repo) notFound();
  const issueCount = (await readIssues(`${owner}/${name}`)).filter((item) => item.state === "OPEN").length;
  return <RepoChrome repo={repo} issueCount={issueCount}>{children}</RepoChrome>;
}
