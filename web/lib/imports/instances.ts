/**
 * [INPUT]: 管理员配置的 GitLab HTTPS 地址。
 * [OUTPUT]: 凭证管理和迁入向导允许选择的来源。
 * [POS]: 只将站点 URL 传给浏览器，私有 CA、网络配置仅由导入进程使用。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export function instances() {
  const origins = new Set(["https://github.com", "https://gitlab.com"]);
  for (const input of (process.env.WEB_IMPORT_GITLAB || "").split(",")) {
    if (!input.trim()) continue;
    const value = new URL(input.trim());
    if (value.protocol !== "https:" || value.username || value.password || value.search || value.hash) throw new Error("Invalid import instance");
    origins.add(value.origin + value.pathname.replace(/\/$/, ""));
  }
  return [...origins];
}
