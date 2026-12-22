/**
 * [INPUT]: 公有平台和本人已保存的第三方托管配置。
 * [OUTPUT]: 去重后的来源实例，拒绝跨平台重复登记。
 * [POS]: 自建地址随本人凭证配置保存，不依赖部署环境白名单。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { httpsUrl, type Instance, type Provider } from "./source";

export function normalizeInstance(raw: string, provider: Provider) {
  if (provider === "github" || provider === "gitlab") {
    const expected = provider === "github" ? "https://github.com" : "https://gitlab.com";
    const url = httpsUrl(raw.trim());
    if (!url || url.origin + url.pathname.replace(/\/+$/, "") !== expected) throw new Error("Invalid import instance");
    return expected;
  }
  const url = httpsUrl(raw.trim());
  if (!url || ["github.com", "gitlab.com"].includes(url.hostname.replace(/\.+$/, ""))) throw new Error("Invalid import instance");
  return url.origin + url.pathname.replace(/\/+$/, "");
}

export function instances(configured: Array<Pick<Instance, "instance" | "provider">> | string = [], legacyGhes = ""): Instance[] {
  const sites = new Map<string, Provider>([["https://github.com", "github"], ["https://gitlab.com", "gitlab"]]);
  const rows = typeof configured === "string"
    ? [
        ...configured.split(",").filter(Boolean).map(instance => ({ instance, provider: "gitlab-self-managed" as const })),
        ...legacyGhes.split(",").filter(Boolean).map(instance => ({ instance, provider: "ghes" as const })),
      ]
    : configured;
  for (const row of rows) {
    if (!row || !row.instance || !row.provider) continue;
    const instance = normalizeInstance(row.instance, row.provider);
    if (sites.has(instance) && sites.get(instance) !== row.provider) throw new Error("Conflicting import providers");
    sites.set(instance, row.provider);
  }
  return Array.from(sites, ([instance, provider]) => ({ instance, provider }));
}
