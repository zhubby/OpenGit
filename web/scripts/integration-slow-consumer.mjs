/**
 * [INPUT]: 一次性真实 OpenGit 客户端、专用仓库、生产 Web 地址与临时个人令牌。
 * [OUTPUT]: 暂停 TCP 读取触发真实 SSE 队列溢出后的控制帧、资源释放和续读证据。
 * [POS]: 可选的隔离故障验收，不修改产品队列限制或伪造上游事件。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { readFileSync } from "node:fs";
import * as grpc from "@grpc/grpc-js";
import { loadSync } from "@grpc/proto-loader";

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

export async function slowConsumerAcceptance({ target, caFile, protoFile, token, repository, webOrigin, publicOrigin, onProgress = () => {} }) {
  const definition = loadSync(protoFile, { includeDirs: [path.dirname(protoFile)], keepCase: false, longs: String, defaults: true });
  const Client = grpc.loadPackageDefinition(definition).opengit.v1.OpenGit;
  const client = new Client(target, grpc.credentials.createSsl(readFileSync(caFile)), { "grpc.ssl_target_name_override": "localhost" });
  const metadata = new grpc.Metadata();
  metadata.set("authorization", `Bearer ${token}`);
  const rpc = (method, input = {}) => new Promise((resolve, reject) => client[method](input, metadata, { deadline: new Date(Date.now() + 10_000) }, (error, output) => error ? reject(error) : resolve(output)));
  let response;
  let request;
  let transportError;
  try {
    const csrfResponse = await fetch(`${webOrigin}/api/auth/csrf`);
    assert.equal(csrfResponse.status, 200);
    const csrf = (await csrfResponse.json()).data.token;
    const login = await fetch(`${webOrigin}/api/auth/session`, {
      method: "POST", headers: { "content-type": "application/json", origin: publicOrigin, "x-csrf-token": csrf, cookie: csrfResponse.headers.getSetCookie().map(value => value.split(";", 1)[0]).join("; ") },
      body: JSON.stringify({ token }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.getSetCookie().map(value => value.split(";", 1)[0]).join("; ");
    await login.arrayBuffer();
    const api = `/api/repos/${repository}`;
    const history = await fetch(`${webOrigin}${api}/events/history?limit=200`, { headers: { cookie } });
    assert.equal(history.status, 200);
    const snapshot = await history.json();
    const initialEvents = snapshot.data.events.length;
    const query = new URLSearchParams({ epoch: snapshot.meta.epoch });
    const streamHeaders = { cookie, "last-event-id": snapshot.meta.nextAfter || "0" };
    response = await new Promise((resolve, reject) => {
      request = http.get(`${webOrigin}${api}/events?${query}`, { headers: streamHeaders, agent: false }, incoming => {
        incoming.on("error", error => { transportError = error; });
        incoming.pause();
        resolve(incoming);
      });
      request.setTimeout(180_000, () => request.destroy(new Error("Slow-consumer socket timeout.")));
      request.on("error", reject);
    });
    assert.equal(response.statusCode, 200);
    assert.equal(String((await rpc("Stats")).activeStreams), "1");
    let generated = 0;
    const started = Date.now();
    let released = false;
    // 本地 TCP 缓冲可吸收多批事件，因此使用真实小事件持续填充，最多三万条。
    while (generated < 30_000 && Date.now() - started < 180_000) {
      for (let index = 0; index < 500; index++) {
        if (transportError) throw transportError;
        if (Date.now() - started >= 180_000) break;
        await rpc("Comment", { repo: repository, number: "1", body: `Paused SSE acceptance ${generated++}` });
      }
      await delay(600);
      const active = String((await rpc("Stats")).activeStreams);
      onProgress({ generated, activeStreams: active, elapsedMs: Date.now() - started });
      if (active === "0") { released = true; break; }
      assert.equal(active, "1");
    }
    if (transportError) throw transportError;
    assert.ok(released, `Paused client did not trigger resource release after ${generated} real events.`);
    let text = "";
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { response.destroy(); reject(new Error("Overflow response did not finish after client resumed.")); }, 15_000);
      response.setEncoding("utf8");
      response.on("data", chunk => { text += chunk; if (text.length > 20 * 1024 * 1024) response.destroy(new Error("Slow-consumer response exceeds test bound.")); });
      response.once("end", () => { clearTimeout(timeout); resolve(); });
      response.once("error", error => { clearTimeout(timeout); reject(error); });
      response.resume();
    });
    assert.match(text, /event: resync_required\ndata: \{"retryable":false\}/);
    assert.doesNotMatch(text, /event: (?:session_expired|live_unavailable|access_revoked)/);
    const frames = text.split("\n\n").filter(frame => frame.includes("event: resync_required"));
    assert.equal(frames.length, 1);
    assert.doesNotMatch(frames[0], /^id:/m);
    // 控制帧要求重新快照，逐页读取真实历史并核对所有已确认写入。
    let after = "0";
    let count = 0;
    let pages = 0;
    for (;;) {
      assert.ok(pages < 200, "Recovery snapshot exceeds the disposable event bound.");
      const parameters = new URLSearchParams({ limit: "200", ...(pages ? { after, epoch: snapshot.meta.epoch } : {}) });
      const page = await fetch(`${webOrigin}${api}/events/history?${parameters}`, { headers: { cookie }, signal: AbortSignal.timeout(10_000) });
      assert.equal(page.status, 200);
      const body = await page.json();
      assert.equal(body.meta.epoch, snapshot.meta.epoch);
      for (const event of body.data.events) {
        assert.ok(BigInt(event.id) > BigInt(after), "Recovery snapshot IDs must strictly increase.");
        after = event.id;
        count++;
      }
      pages++;
      if (body.data.events.length < 200) break;
    }
    assert.equal(count, initialEvents + generated);
    const reopened = await fetch(`${webOrigin}${api}/events?${query}`, { headers: { cookie, "last-event-id": after }, signal: AbortSignal.timeout(10_000) });
    assert.equal(reopened.status, 200);
    const reader = reopened.body.getReader();
    try {
      const added = await rpc("Comment", { repo: repository, number: "1", body: "Live event after slow-consumer resynchronization" });
      assert.ok(added.id);
      let live = "";
      while (!/event: opengit.event\nid: [0-9]+\ndata: [^\n]+\n\n/.test(live)) {
        const part = await reader.read();
        assert.equal(part.done, false);
        live += new TextDecoder().decode(part.value);
        assert.ok(live.length < 64 * 1024, "Recovered live event exceeds the test bound.");
      }
      const id = /^id: ([0-9]+)$/m.exec(live)?.[1];
      assert.ok(id && BigInt(id) > BigInt(after));
    } finally { await reader.cancel(); reader.releaseLock(); }
    const deadline = Date.now() + 8_000;
    while (String((await rpc("Stats")).activeStreams) !== "0") {
      assert.ok(Date.now() < deadline, "Recovery stream did not release after cancellation.");
      await delay(100);
    }
    return { passed: true, generated, controlFrame: "resync_required", streamReleasedBeforeReadResumed: true, snapshotEvents: count, snapshotPages: pages, liveEventAfterResync: true, reconnectStatus: reopened.status, activeStreamsAfterCancel: "0", rateLimitDisabledDuringLoad: true, durationMs: Date.now() - started };
  } finally {
    response?.destroy();
    request?.destroy();
    client.close();
  }
}
