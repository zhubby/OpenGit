/**
 * [INPUT]: 仓库规范名称、Web 启动时的地址加载状态与选定的外部地址和部署环境。
 * [OUTPUT]: 不含访问凭据、分支或文件路径的生效地址与克隆链接，错误配置仅停用对应协议。
 * [POS]: 仅供同源检查与公开链接使用。SSR 的内部 API 和 gRPC 目标不受管理员修改的地址影响。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import type { WebOrigins } from "../admin/deployment";

export type CloneUrls = { http: string | null; ssh: string | null };
export const emptyOrigins: WebOrigins = { webOrigin: "", gitHttpOrigin: "", gitSshOrigin: "" };

// Next.js 的启动钩子、路由与服务端组件可能打包在不同模块中，共享本进程启动时的快照。
const runtime = globalThis as typeof globalThis & { __opengitOrigins?: WebOrigins };

export function applyOrigins({ webOrigin, gitHttpOrigin, gitSshOrigin }: WebOrigins) {
  runtime.__opengitOrigins = Object.freeze({ webOrigin, gitHttpOrigin, gitSshOrigin });
}

export function originsReady() {
  return process.env.OPENGIT_WEB_DATA_SOURCE !== "remote" || runtime.__opengitOrigins !== undefined;
}

export function appliedOrigins() {
  return runtime.__opengitOrigins ?? emptyOrigins;
}

export function publicOrigin(value: string, ssh = false): URL | null {
  if (!/^(https?|ssh):\/\/[^\s/?#@\\%*]+\/?$/i.test(value)) return null;
  try {
    const url = new URL(value);
    if (!url.hostname || url.port === "0" || url.username || url.password) return null;
    if (ssh ? url.protocol !== "ssh:" : !["https:", "http:"].includes(url.protocol)) return null;
    return url;
  } catch {
    return null;
  }
}

export function activeOrigins(env: NodeJS.ProcessEnv = process.env): WebOrigins {
  const overrides = env === process.env ? appliedOrigins() : emptyOrigins;
  const raw = overrides.webOrigin || env.WEB_ORIGIN?.trim();
  const web = publicOrigin(raw || "http://localhost");
  const host = web?.hostname;
  const http = publicOrigin(overrides.gitHttpOrigin || env.OPENGIT_GIT_HTTP_ORIGIN?.trim()
    || (host ? `https://${host}:${env.OPENGIT_HTTPS_PORT?.trim() || "8443"}` : ""));
  const ssh = publicOrigin(overrides.gitSshOrigin || env.OPENGIT_GIT_SSH_ORIGIN?.trim()
    || (host ? `ssh://${host}:${env.OPENGIT_SSH_PORT?.trim() || "2222"}` : ""), true);
  return {
    webOrigin: raw && web ? web.origin : "",
    gitHttpOrigin: http?.origin ?? "",
    gitSshOrigin: ssh ? `ssh://${ssh.host}` : "",
  };
}

export function cloneUrls(owner: string, repo: string, env: NodeJS.ProcessEnv = process.env): CloneUrls {
  const { gitHttpOrigin, gitSshOrigin } = activeOrigins(env);
  const path = `/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}.git`;
  return {
    http: gitHttpOrigin ? gitHttpOrigin + path : null,
    ssh: gitSshOrigin ? `ssh://git@${gitSshOrigin.slice("ssh://".length)}${path}` : null,
  };
}
