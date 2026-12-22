/**
 * [INPUT]: 本人凭证配置的平台与实例、用户粘贴的 HTTPS 项目地址。
 * [OUTPUT]: 规范仓库地址和由平台类型、实例地址共同确定的凭证作用域。
 * [POS]: 浏览器与 BFF 共享路径解析，网络出口由独立导入进程再次检查。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export const providers = ["github", "gitlab", "gitlab-self-managed", "ghes"] as const;
export type Provider = typeof providers[number];
export type Instance = { instance: string; provider: Provider };

export function sameInstance(a: Instance, b: Instance | null) {
  return a.instance === b?.instance && a.provider === b.provider;
}

// 旧版只有两个公有站点和自建 GitLab。不能根据今天的登记表重新解释旧令牌或任务。
export function legacyProvider(instance: string): Provider {
  if (instance === "https://github.com") return "github";
  if (instance === "https://gitlab.com") return "gitlab";
  return "gitlab-self-managed";
}

export function httpsUrl(raw: string) {
  if (raw.length > 1024 || /[\s\x00-\x1f\x7f\\%?#@]/.test(raw) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(raw) || !raw.startsWith("https://")) return null;
  try { return new URL(raw); } catch { return null; }
}

export function parseSource(raw: string, instances: Instance[]) {
  const url = httpsUrl(raw);
  if (!url) return null;
  const path = url.pathname.replace(/\/$/, "").replace(/\.git$/, "");
  const source = url.origin + path;
  const match = instances.filter(site => source.startsWith(site.instance + "/"))
    .sort((a, b) => b.instance.length - a.instance.length)[0];
  if (!match) return null;
  const { instance, provider } = match;
  const segments = source.slice(instance.length + 1).split("/");
  if (segments.length < 2 || ((provider === "github" || provider === "ghes") && segments.length !== 2) ||
    !segments.every(s => /^[A-Za-z0-9_.-]+$/.test(s) && !s.includes("..") && s !== "-" && !s.startsWith("."))) return null;
  return { instance, provider, source: source + ".git", name: segments[segments.length - 1].toLowerCase() };
}
