/**
 * [INPUT]: 本人已保存的第三方托管配置。
 * [OUTPUT]: 去重后的来源实例，拒绝跨平台重复登记。
 * [POS]: 按平台规范化实例根地址，自建 GitLab 可直接使用 HTTP 或 HTTPS。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { instanceRoot, type Instance, type Provider } from "./source";

export function instances(configured: Array<Pick<Instance, "instance" | "provider">> = []): Instance[] {
  const sites = new Map<string, Provider>([["https://github.com", "github"], ["https://gitlab.com", "gitlab"]]);
  for (const row of configured) {
    if (!row || !row.instance || !row.provider) continue;
    const instance = instanceRoot(row.instance, row.provider);
    if (!instance) {
      continue;
    }
    if (sites.has(instance) && sites.get(instance) !== row.provider) throw new Error("Conflicting import providers");
    sites.set(instance, row.provider);
  }
  return Array.from(sites, ([instance, provider]) => ({ instance, provider }));
}
