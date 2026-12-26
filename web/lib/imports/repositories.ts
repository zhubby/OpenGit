/**
 * [INPUT]: 已配置的第三方来源凭证和平台实例。
 * [OUTPUT]: 当前凭证可读取的仓库摘要，不返回令牌或平台私有字段。
 * [POS]: 导入向导的来源仓库选择器，所有网络请求都限制在已配置平台 API。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Octokit } from "@octokit/rest";
import { Gitlab } from "@gitbeaker/rest";
import type { Credential } from "./storage";
import type { Provider } from "./source";

type ListedRepository = { id: string; owner: string; name: string; fullName: string; source: string; branch: string; description: string; private: boolean };
const text = (value: unknown) => typeof value === "string" ? value : "";

export async function listSourceRepositories(credential: Credential, token: string): Promise<ListedRepository[]> {
  const provider = credential.provider as Provider;
  if (provider === "github" || provider === "ghes") {
    const baseUrl = provider === "github" ? "https://api.github.com" : credential.instance + "/api/v3";
    const api = new Octokit({ baseUrl, auth: token, log: { debug() {}, info() {}, warn() {}, error() {} } });
    const response = await api.paginate(api.repos.listForAuthenticatedUser, {
      per_page: 100,
      visibility: "all",
      affiliation: "owner,collaborator,organization_member",
      sort: "updated",
      direction: "desc",
    });
    return response.slice(0, 500).map((repo): ListedRepository => {
      const owner = text(repo.owner?.login);
      const name = text(repo.name);
      return { id: String(repo.id), owner, name, fullName: text(repo.full_name) || `${owner}/${name}`, source: `${credential.instance}/${text(repo.full_name)}.git`, branch: text(repo.default_branch) || "main", description: text(repo.description), private: repo.private === true };
    }).filter(repo => repo.owner && repo.name);
  }

  const api = new Gitlab({ host: credential.instance, token });
  const response = await api.Projects.all({ membership: true, perPage: 100, orderBy: "last_activity_at", sort: "desc", showExpanded: true });
  const projects = Array.isArray(response) ? response : response.data;
  return projects.slice(0, 500).map((project): ListedRepository => {
    const row = project as unknown as Record<string, unknown>;
    const fullName = text(row.path_with_namespace);
    const source = text(row.http_url_to_repo);
    const branch = text(row.default_branch) || "main";
    const segments = fullName.split("/");
    const name = text(row.path) || segments.at(-1) || "";
    const owner = segments.slice(0, -1).join("/");
    return { id: String(row.id ?? fullName), owner, name, fullName, source, branch, description: text(row.description), private: text(row.visibility) !== "public" };
  }).filter(repo => repo.fullName && repo.name && repo.source);
}
