/**
 * [INPUT]: 仓库规范名称、Web 对外入口和部署方声明的 Git HTTP、SSH 入口。
 * [OUTPUT]: 不含访问凭据、分支或文件路径的克隆地址，错误配置仅停用对应协议。
 * [POS]: 代码页服务端配置边界，不向浏览器暴露 gRPC 或内部 API 地址。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
export type CloneUrls = { http: string | null; ssh: string | null };

function publicOrigin(value: string, ssh = false): URL | null {
  if (!/^(https?|ssh):\/\/[^\s/?#@\\%]+\/?$/i.test(value)) return null;
  try {
    const url = new URL(value);
    if (!url.hostname || url.port === "0" || url.username || url.password) return null;
    if (ssh ? url.protocol !== "ssh:" : !["https:", "http:"].includes(url.protocol)) return null;
    return url;
  } catch {
    return null;
  }
}

export function cloneUrls(owner: string, repo: string, env: NodeJS.ProcessEnv = process.env): CloneUrls {
  const host = publicOrigin(env.WEB_ORIGIN?.trim() || "http://localhost")?.hostname;
  const httpOrigin = env.OPENGIT_GIT_HTTP_ORIGIN?.trim()
    || (host ? `https://${host}:${env.OPENGIT_HTTPS_PORT?.trim() || "8443"}` : "");
  const sshOrigin = env.OPENGIT_GIT_SSH_ORIGIN?.trim()
    || (host ? `ssh://${host}:${env.OPENGIT_SSH_PORT?.trim() || "2222"}` : "");
  const http = publicOrigin(httpOrigin);
  const ssh = publicOrigin(sshOrigin, true);
  const path = `/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}.git`;
  return {
    http: http ? http.origin + path : null,
    ssh: ssh ? `ssh://git@${ssh.host}${path}` : null,
  };
}
