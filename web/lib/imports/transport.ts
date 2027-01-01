/**
 * [INPUT]: 凭证绑定的来源实例、当前导入许可、只读 API 请求、可选私有 CA 和取消信号。
 * [OUTPUT]: 限制来源及路径的 GET 传输、GitHub 与 GitLab 客户端和仅本次操作使用的连接池。
 * [POS]: 仓库列表与协作历史共用，拒绝重定向，限制响应大小与重试次数。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Octokit } from "@octokit/rest";
import { Gitlab } from "@gitbeaker/rest";
import { importAllowed } from "../admin/web-deployment";
import { createRequesterFn, type RequestOptions } from "@gitbeaker/requester-utils";
import { Agent, request, type Dispatcher } from "undici";
import { lookup } from "node:dns";
import { BlockList } from "node:net";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { isCanonicalInstance, type Instance } from "./source";

export function withinApi(url: URL, base: URL) {
  return url.origin === base.origin && url.pathname.startsWith(base.pathname) && !url.username && !url.password;
}

// SDK 负责认证、路径编码和参数。传输只接受已配置实例的只读请求，绝不跟随任意 Link 地址。
export function transport(base: URL, agent: Dispatcher, signal?: AbortSignal) {
  return async (input: string | URL, headers: Record<string, string>) => {
    const url = new URL(input);
    if (!withinApi(url, base)) throw new Error("HISTORY_ORIGIN");
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      const result = await request(url, { dispatcher: agent, method: "GET", headers, signal,
        headersTimeout: 15000, bodyTimeout: 20000 });
      const status = result.statusCode;
      if (status !== 200) {
        result.body.on("error", () => {}).destroy();
        const after = Number(result.headers["retry-after"] ?? 1);
        if (attempt < 2 && (status === 429 || status === 502 || status === 403 && result.headers["retry-after"]) && after >= 0 && after <= 15) {
          await delay(1000 * after, undefined, { signal });
          continue;
        }
        throw new Error(status === 429 ? "HISTORY_RATE" : "HISTORY_ACCESS");
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of result.body) {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) throw new Error("HISTORY_LIMIT");
        chunks.push(chunk);
      }
      const data = Buffer.concat(chunks).toString("utf8");
      const out: Record<string, string> = {};
      for (const [key,value] of Object.entries(result.headers)) if (typeof value === "string") out[key] = value;
      return { status, headers: out, data };
    }
  };
}

export function githubClient(baseUrl: string, get: ReturnType<typeof transport>, token?: string) {
  return new Octokit({ baseUrl, auth: token || undefined, request: { fetch: async (url: string, init: RequestInit) => {
    const result = await get(url, Object.fromEntries(new Headers(init.headers)));
    return new Response(result.data, { status: result.status, headers: result.headers });
  } }, log: { debug() {}, info() {}, warn() {}, error() {} } });
}

export function gitlabClient(instance: string, get: ReturnType<typeof transport>, token?: string) {
  const requesterFn = createRequesterFn(async (_, options) => options, async (endpoint, options) => {
    const params = options as RequestOptions;
    const url = new URL(endpoint, String(params.prefixUrl).replace(/\/?$/, "/"));
    url.search = params.searchParams || "";
    const result = await get(url, params.headers ?? {});
    return { status: result.status, headers: result.headers, body: JSON.parse(result.data) };
  });
  return new Gitlab({ host: instance, requesterFn, ...(token ? { token } : {}) });
}

// 公共 API 仅解析公网地址。连接使用同次解析筛选出的地址，禁止后续重解析。
const excluded = new BlockList();
for (const [ip, bits] of [
  ["0.0.0.0",8], ["10.0.0.0",8], ["100.64.0.0",10], ["127.0.0.0",8],
  ["169.254.0.0",16], ["172.16.0.0",12], ["192.0.0.0",24], ["192.0.2.0",24],
  ["192.168.0.0",16], ["198.18.0.0",15], ["198.51.100.0",24], ["203.0.113.0",24],
  ["224.0.0.0",3],
] as const) excluded.addSubnet(ip, bits);

export async function sourceAgent({ provider, instance }: Instance) {
  if (!isCanonicalInstance({ provider, instance }) || !importAllowed(instance)) throw new Error("SOURCE_INVALID");
  const ca = provider === "ghes" ? process.env.WEB_IMPORT_GHES_CA : process.env.WEB_IMPORT_GITLAB_CA;
  const custom = provider === "ghes" || provider === "gitlab-self-managed";
  return new Agent({ connect: custom ? { timeout: 12000, ...(ca && instance.startsWith("https://") ? { ca: await readFile(ca) } : {}) } : {
    timeout: 12000,
    lookup(host, options, callback) {
      lookup(host, { all: true }, (error, addresses) => {
        const usable = addresses?.filter(({ address, family }) => family === 4
          ? !excluded.check(address) : /^[23][0-9a-f]{3}:/i.test(address) && !/^(2002:|2001:db8:)/i.test(address));
        if (error || !usable?.length) return callback(error || new Error("HISTORY_ADDRESS"), "", 0);
        if (options.all) return callback(null, usable);
        callback(null, usable[0].address, usable[0].family);
      });
    },
  } }).compose(dispatch => (options, handler) => {
    // 列表、历史分页和延迟重试都在真正发起请求前重新读取策略。
    if (!importAllowed(instance)) throw new Error("SOURCE_INVALID");
    return dispatch(options, handler);
  });
}
