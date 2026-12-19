/**
 * [INPUT]: Repository path parameters and configured Web data source.
 * [OUTPUT]: Issue-only repository list.
 * [POS]: P0 Issue list route.
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { IssueBrowser } from "@/components/issue-browser";
import { readIssues } from "@/lib/opengit/data-source";
export const metadata = { title: "Issues" };
export default async function IssuesPage({ params }: { params: Promise<{ owner: string; repo: string }> }) {
  const { owner, repo } = await params;
  const issues = await readIssues(`${owner}/${repo}`);
  return <><div className="mb-5 flex items-center justify-between gap-3"><h1 className="font-pixel text-4xl font-semibold">Issues</h1><span className="text-xs text-muted-foreground">{process.env.OPENGIT_WEB_DATA_SOURCE === "remote" ? "OpenGit" : "Read-only demo"}</span></div><IssueBrowser issues={issues} /></>;
}
