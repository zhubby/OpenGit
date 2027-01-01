/**
 * [INPUT]: 一次性 OpenGit TLS 地址、CA、协议路径与临时个人令牌。
 * [OUTPUT]: 64 条真实 Subscribe 占用、额外请求的容量拒绝和可核查的资源释放。
 * [POS]: 仅供隔离验收 runner 使用，不参与产品 BFF 或已有实例。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import * as grpc from "@grpc/grpc-js";
import { loadSync } from "@grpc/proto-loader";

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const subscriptionLimit = 64;

export function integrationStreams({ target, caFile, protoFile, token, repository }) {
  const definition = loadSync(protoFile, { includeDirs: [path.dirname(protoFile)], keepCase: false, longs: String, enums: String, defaults: true, bytes: Buffer });
  const namespace = grpc.loadPackageDefinition(definition).opengit.v1;
  const client = new namespace.OpenGit(target, grpc.credentials.createSsl(readFileSync(caFile)), { "grpc.ssl_target_name_override": "localhost" });
  const held = new Set();
  const metadata = () => {
    const value = new grpc.Metadata();
    value.set("authorization", `Bearer ${token}`);
    return value;
  };
  const stats = () => new Promise((resolve, reject) => client.Stats({}, metadata(), { deadline: new Date(Date.now() + 5_000) }, (error, result) => error ? reject(error) : resolve(result)));
  async function waitForCount(wanted) {
    const deadline = Date.now() + 8_000;
    while (Date.now() < deadline) {
      const active = String((await stats()).activeStreams);
      if (active === String(wanted)) return active;
      await delay(100);
    }
    throw new Error("Disposable upstream stream count did not reach the required value.");
  }
  async function release() {
    for (const stream of held) stream.cancel();
    held.clear();
    return { activeStreams: await waitForCount(0) };
  }
  async function saturate() {
    await release();
    try {
      for (let index = 0; index < subscriptionLimit; index++) {
        const stream = client.Subscribe({ repo: repository, after: "0", limit: "1", epoch: "" }, metadata());
        held.add(stream);
        await new Promise((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error("Disposable subscription did not produce its first real event.")), 5_000);
          stream.once("data", () => { clearTimeout(timeout); resolve(); });
          stream.on("data", () => {});
          stream.on("error", error => { clearTimeout(timeout); if (error.code !== grpc.status.CANCELLED) reject(error); });
        });
      }
      const activeStreams = await waitForCount(subscriptionLimit);
      const rejectedCode = await new Promise((resolve, reject) => {
        const excess = client.Subscribe({ repo: repository, after: "0", limit: "1", epoch: "" }, metadata());
        const timeout = setTimeout(() => { excess.cancel(); reject(new Error("Excess subscription was not rejected.")); }, 5_000);
        excess.on("data", () => { clearTimeout(timeout); excess.cancel(); reject(new Error("Excess subscription bypassed upstream admission.")); });
        excess.on("error", error => { clearTimeout(timeout); resolve(error.code); });
      });
      if (rejectedCode !== grpc.status.RESOURCE_EXHAUSTED) throw new Error("Upstream did not report RESOURCE_EXHAUSTED.");
      return { activeStreams, rejectedCode };
    } catch (error) {
      await release();
      throw error;
    }
  }
  return { saturate, release, async close() { try { await release(); } finally { client.close(); } } };
}
