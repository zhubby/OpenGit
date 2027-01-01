/**
 * [INPUT]: 已配置的第三方来源凭证、平台实例和当前导入许可。
 * [OUTPUT]: 当前凭证可读取的仓库摘要，不返回令牌或平台私有字段。
 * [POS]: 导入向导的来源仓库选择器，GitLab 来源由凭证实例与项目路径确定，忽略反向代理返回的克隆地址。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { githubClient, gitlabClient, sourceAgent, transport } from "./transport";
import type { Credential } from "./storage";
import { parseSource } from "./source";

type ListedRepository = { id: string; owner: string; name: string; fullName: string; source: string; branch: string; description: string; private: boolean };
const text = (value: unknown) => typeof value === "string" ? value : "";

export async function listSourceRepositories(credential: Credential, token: string): Promise<ListedRepository[]> {
  const { provider, instance } = credential;
  const agent = await sourceAgent(credential);
  try {
    if (provider === "github" || provider === "ghes") {
      const baseUrl = provider === "github" ? "https://api.github.com" : instance + "/api/v3";
      const api = githubClient(baseUrl, transport(new URL(baseUrl + "/"), agent), token);
      const repositories: ListedRepository[] = [];
      for (let page = 1; page <= 5; page++) {
        const response = await api.repos.listForAuthenticatedUser({
          per_page: 100, page, visibility: "all", affiliation: "owner,collaborator,organization_member",
          sort: "updated", direction: "desc",
        });
        for (const repo of response.data.slice(0, 100)) {
          const owner = text(repo.owner?.login);
          const name = text(repo.name);
          const fullName = text(repo.full_name) || `${owner}/${name}`;
          const parsed = parseSource(instance + "/" + fullName, [credential]);
          if (!owner || !name || !parsed) continue;
          repositories.push({ id: String(repo.id), owner, name, fullName, source: parsed.source,
            branch: text(repo.default_branch) || "main", description: text(repo.description), private: repo.private === true });
        }
        if (!/rel="next"/.test(response.headers.link || "")) break;
      }
      return repositories;
    }
    const get = transport(new URL(instance + "/api/v4/"), agent);
    const api = gitlabClient(instance, get, token);
    const repositories: ListedRepository[] = [];
    for (let page = 1; page <= 5; page++) {
      const response = await api.Projects.all({ pagination: "offset", membership: true, perPage: 100, page, orderBy: "last_activity_at", sort: "desc", showExpanded: true });
      for (const project of response.data.slice(0, 100)) {
        const fullName = text(project.path_with_namespace);
        const parsed = parseSource(instance + "/" + fullName + ".git", [credential]);
        if (!parsed) continue;
        const split = fullName.lastIndexOf("/");
        repositories.push({
          id: String(project.id ?? fullName), owner: fullName.slice(0, split), name: fullName.slice(split + 1),
          fullName, source: parsed.source, branch: text(project.default_branch) || "main",
          description: text(project.description), private: project.visibility !== "public",
        });
      }
      if (!response.paginationInfo.next) break;
    }
    return repositories;
  } finally { await agent.destroy(); }
}
