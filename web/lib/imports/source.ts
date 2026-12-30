/**
 * [INPUT]: 本人凭证配置的平台与实例、来源仓库地址与待校验的凭证字段。
 * [OUTPUT]: 规范化仓库地址，凭证作用域包含平台、协议、主机、端口和路径前缀。
 * [POS]: 浏览器与 BFF 共享路径解析，网络出口由独立导入进程再次检查。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { createHash } from "node:crypto";
export const providers = ["github", "gitlab", "gitlab-self-managed", "ghes"] as const;
export type Provider = typeof providers[number];
export type Instance = { instance: string; provider: Provider };

export function isProvider(value: unknown): value is Provider {
  return typeof value === "string" && (providers as readonly string[]).includes(value);
}

export function sameInstance(a: Instance, b: Instance | null) {
  return a.instance === b?.instance && a.provider === b.provider;
}

// 仅供启动归一化解释 1.17 及更早的持久数据。正常请求必须使用已持久化的平台字段。
export function legacyProvider(instance: string): Provider {
  if (instance === "https://github.com") return "github";
  if (instance === "https://gitlab.com") return "gitlab";
  return "gitlab-self-managed";
}

/** Stable digest for persisted repository import requests. */
export function importRequestDigest(input: {
  instance: string; provider: Provider; source: string; name: string; owner: string;
  branch: string; history: boolean; credentialId: string;
}) {
  return createHash("sha256").update(JSON.stringify({
    instance: input.instance,
    provider: input.provider,
    source: input.source,
    name: input.name,
    owner: input.owner,
    branch: input.branch,
    history: input.history,
    credentialId: input.credentialId,
  })).digest("hex") as string;
}

function webUrl(raw: string) {
  if (raw.length > 1024 || /[\s\x00-\x1f\x7f\\%?#@]/.test(raw) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(raw) ||
    !/^https?:\/\/[^/]/.test(raw) || raw.includes(":///")) return null;
  try {
    const url = new URL(raw);
    return url.pathname.includes("%") || url.port === "0" ? null : url;
  } catch { return null; }
}

// 仅自建 GitLab 支持 HTTP，保留用户指定的协议。
export function instanceRoot(raw: string, provider: Provider) {
  const url = webUrl(raw.trim());
  if (!url || (url.protocol === "http:" && provider !== "gitlab-self-managed")) return null;
  const root = url.origin + url.pathname.replace(/\/+$/, "");
  if (provider === "github" || provider === "gitlab") {
    return root === (provider === "github" ? "https://github.com" : "https://gitlab.com") ? root : null;
  }
  if (["github.com", "gitlab.com"].includes(url.hostname.replace(/\.+$/, "")) ||
      /(?:\/api\/v[34]|\.git)$/i.test(root)) return null;
  return root;
}

export function isCanonicalInstance({ instance, provider }: Instance) {
  return instanceRoot(instance, provider) === instance;
}

export type CredentialErrors = Partial<Record<"label" | "instance" | "token", string>>;

export function credentialErrors(input: Instance & { label: string; token: string }, rows: (Instance & { label: string })[]) {
  const { provider, label, token } = input;
  const root = instanceRoot(input.instance, provider);
  const errors: CredentialErrors = {};
  if (!label || label !== label.trim() || label.length > 64 || /[\x00-\x1f\x7f]/.test(label)) errors.label = "label_invalid";
  else if (rows.some(row => row.instance === root && row.label === label)) errors.label = "label_duplicate";
  if (!root) errors.instance = provider === "ghes" ? "ghes_invalid" : "instance_invalid";
  else if (rows.some(row => row.instance === root && row.provider !== provider)) errors.instance = "instance_conflict";
  if (!/^[\x21-\x7e]{1,4096}$/.test(token)) errors.token = "token_invalid";
  else if (token === label) errors.token = "token_matches_label";
  return errors;
}

export function parseSource(raw: string, instances: Instance[]) {
  const url = webUrl(raw);
  if (!url) return null;
  const path = url.pathname.replace(/\/$/, "").replace(/\.git$/, "");
  const source = url.origin + path;
  const match = instances.filter(site => source.startsWith(site.instance + "/"))
    .sort((a, b) => b.instance.length - a.instance.length)[0];
  if (!match || (url.protocol === "http:" && match.provider !== "gitlab-self-managed")) return null;
  const { instance, provider } = match;
  const segments = source.slice(instance.length + 1).split("/");
  if (segments.length < 2 || ((provider === "github" || provider === "ghes") && segments.length !== 2) ||
    !segments.every(s => /^[A-Za-z0-9_.-]+$/.test(s) && !s.includes("..") && s !== "-" && !s.startsWith("."))) return null;
  return { instance, provider, source: source + ".git", name: segments[segments.length - 1].toLowerCase() };
}
