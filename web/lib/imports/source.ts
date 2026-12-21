/**
 * [INPUT]: 管理员登记的 GitLab 实例和用户粘贴的 HTTPS 项目地址。
 * [OUTPUT]: 无凭证、无查询参数的规范地址和精确的凭证作用域。
 * [POS]: 浏览器与 BFF 共享路径解析，网络出口由独立导入进程再次检查。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export function parseSource(raw: string, instances: string[]) {
  if (raw.length > 1024 || /[\s\\%?#@]/.test(raw) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(raw) || !raw.startsWith("https://")) return null;
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (url.username || url.password || url.protocol !== "https:") return null;
  const path = url.pathname.replace(/\/$/, "").replace(/\.git$/, "");
  const source = url.origin + path;
  const instance = instances.filter(value => source.startsWith(value + "/")).sort((a, b) => b.length - a.length)[0];
  if (!instance) return null;
  const segments = source.slice(instance.length + 1).split("/");
  if (segments.length < 2 || (instance === "https://github.com" && segments.length !== 2) ||
    !segments.every(s => /^[A-Za-z0-9_.-]+$/.test(s) && !s.includes("..") && s !== "-" && !s.startsWith("."))) return null;
  return { instance, source: source + ".git", name: segments[segments.length - 1].toLowerCase() };
}
