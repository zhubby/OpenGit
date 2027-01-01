/**
 * [INPUT]: 本地演示账号、组织和已有工作项样例。
 * [OUTPUT]: 可区分所有者和开放状态的项目目录，以及同一批项目的看板。
 * [POS]: 仅演示模式使用，真实请求不回退样例。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { issues } from "@/lib/fixtures";
import type { Card, Project } from "./model";

export const fixtureProjects: Project[] = [
  { id: "00000000000040008000000000000001", owner: "studio", name: "Roadmap", description: "Project planning", updated: "2 hr ago", closed: false },
  { id: "00000000000040008000000000000012", owner: "alice", name: "Workbench", description: "Terminal UI and repository tools", updated: "2 min ago", closed: false },
  { id: "00000000000040008000000000000003", owner: "studio", name: "Release-1", description: "First stable release", updated: "4 days ago", closed: true },
  { id: "00000000000040008000000000000004", owner: "studio", name: "Developer-tools", description: "Git client and developer experience", updated: "yesterday", closed: false },
];

export function fixtureBoard(project: Project) {
  const columns = ["Todo", "In Progress", "Done"].map((name, index) => ({ id: String(index + 1), name }));
  const items: Card[] = project.id === fixtureProjects[0].id ? issues.map((issue, i) => ({
    id: String(i + 1), repo: issue.repo, number: String(issue.number), column: issue.state === "CLOSED" ? "3" : i % 2 ? "1" : "2",
    title: issue.title, kind: issue.kind ?? "issue", labels: issue.labels, note: "", state: issue.state.toLowerCase(),
  })) : [];
  return { project, columns, items };
}
