/**
 * [INPUT]: 显式 HTTPS 地址、私有管理员令牌文件及真实 TLS gRPC 配置。
 * [OUTPUT]: 有界 RPC、无凭据日志的 JSON 断言和当前账号浏览器会话。
 * [POS]: 集群业务验收辅助，只发固定测试资源操作，不读取现有管理员登录文件。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import * as grpc from "@grpc/grpc-js";
import { loadSync } from "@grpc/proto-loader";
export function clusterRpc() {
  const target = process.env.OPENGIT_GRPC_TARGET;
  const ca = process.env.OPENGIT_GRPC_CA_FILE;
  assert(target && ca, "Explicit TLS gRPC target and CA are required.");
  return readFile(ca).then(root => {
    const file = path.resolve(process.env.OPENGIT_PROTO_FILE ?? "../proto/opengit.proto");
    const loaded = grpc.loadPackageDefinition(loadSync(file, { includeDirs: [path.dirname(file)], longs: String, enums: String, defaults: true, bytes: Buffer }));
    const client = new loaded.opengit.v1.OpenGit(target, grpc.credentials.createSsl(root), process.env.OPENGIT_GRPC_SERVER_NAME ? { "grpc.ssl_target_name_override": process.env.OPENGIT_GRPC_SERVER_NAME } : {});
    const allowed = new Set(["Register", "Profile", "GetRepository", "ListRepositories", "DeleteRepository", "CreateOrganization", "ListOrganizations", "DeleteOrganization", "ListTokens", "RevokeToken", "ReadCode", "ChangeRef", "CommitFile", "CreateRelease", "GetRelease", "UpdateRelease", "ListMembers", "GetOrgPolicy"]);
    async function call(method, input = {}, token = "") {
      assert(allowed.has(method), "Unsupported acceptance RPC.");
      const metadata = new grpc.Metadata(); if (token) metadata.set("authorization", `Bearer ${token}`);
      return new Promise((resolve, reject) => client[method](input, metadata, { deadline: new Date(Date.now() + 15_000) }, (error, result) => error ? reject(Object.assign(new Error(`Acceptance RPC ${method} failed with status ${error.code}.`), { code: error.code })) : resolve(result)));
    }
    async function upload(token, repo, tag, name, bytes, digest) {
      const metadata = new grpc.Metadata(); metadata.set("authorization", `Bearer ${token}`);
      await new Promise((resolve, reject) => {
        const stream = client.Upload(metadata, { deadline: new Date(Date.now() + 30_000) }, error => error ? reject(new Error(`Acceptance upload failed with status ${error.code}.`)) : resolve());
        stream.write({ meta: { repo, tag, name, size: String(bytes.length), sha256: digest } });
        for (let offset = 0; offset < bytes.length; offset += 65536) stream.write({ data: bytes.subarray(offset, offset + 65536) });
        stream.end();
      });
    }
    return { call, upload, close: () => client.close() };
  });
}
export async function csrf(context, origin) {
  const response = await context.request.get("/api/auth/csrf"); assert.equal(response.status(), 200);
  return { origin, "x-csrf-token": (await response.json()).data.token };
}
export async function json(response, expected = 200) {
  assert.equal(response.status(), expected, "An acceptance API returned an unexpected status.");
  assert.match(response.headers()["cache-control"], /no-store/);
  const value = await response.json(); assert(!/og_[0-9a-f]{64}/.test(JSON.stringify(value)), "A response exposed a credential."); return value;
}
export async function mutate(context, origin, route, input, method = "PATCH", extra = {}) { return context.request.fetch(route, { method, headers: { ...await csrf(context, origin), ...extra }, data: input }); }
export async function session(context, origin, token) { return (await json(await mutate(context, origin, "/api/auth/session", { token }, "POST"))).data; }
export async function preference(context, origin, language) { assert.equal((await json(await mutate(context, origin, "/api/account/preferences", { language }))).data.language, language); }
