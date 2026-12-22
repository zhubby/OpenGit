/**
 * [INPUT]: 管理员配置的自建 GitLab 与 GHES 站点。
 * [OUTPUT]: 两个公有平台和去重后的自建实例，拒绝跨平台重复登记。
 * [POS]: 仅向浏览器传送类型和 HTTPS 地址。私有 CA 和网络配置留在服务端。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { httpsUrl, type Instance, type Provider } from "./source";

export function instances(gitlab = process.env.WEB_IMPORT_GITLAB, ghes = process.env.WEB_IMPORT_GHES): Instance[] {
  const sites = new Map<string, Provider>([["https://github.com", "github"], ["https://gitlab.com", "gitlab"]]);
  for (const [provider, list] of [["gitlab-self-managed", gitlab], ["ghes", ghes]] as const) {
    for (const raw of (list || "").split(",")) {
      if (!raw.trim()) continue;
      const url = httpsUrl(raw.trim());
      if (!url || ["github.com", "gitlab.com"].includes(url.hostname.replace(/\.+$/, ""))) throw new Error("Invalid import instance");
      const instance = url.origin + url.pathname.replace(/\/+$/, "");
      if (sites.has(instance) && sites.get(instance) !== provider) throw new Error("Conflicting import providers");
      sites.set(instance, provider);
    }
  }
  return Array.from(sites, ([instance, provider]) => ({ instance, provider }));
}
