/**
 * [INPUT]: 一次性 HTTPS 实例、真实生产构建、临时测试令牌和只控制本次进程的重启钩子。
 * [OUTPUT]: 浏览器导航、BFF 全响应、SSE 送达与重播的原始耗时、分位数，以及独立长测的逐轮历史回读与上游回收证据。
 * [POS]: 仅由 test-integration.mjs 在性能模式下调用，测量失败立即中止，不筛选失败样本。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";

function summary(samples) {
  const values = [...samples].sort((a, b) => a - b);
  assert.ok(values.length && values.every(n => Number.isFinite(n) && n > 0));
  const rank = p => Number(values[Math.ceil(values.length * p / 100) - 1].toFixed(3));
  return { samples: values.length, p50: rank(50), p95: rank(95), p99: rank(99), max: rank(100) };
}

async function home(page) {
  const response = await page.goto("/", { waitUntil: "domcontentloaded" });
  assert.equal(response.status(), 200);
  await page.locator('#repositories a[href="/alice/web-p0"]').first().waitFor({ state: "visible" });
  await page.waitForFunction(() => performance.getEntriesByName("first-contentful-paint").length > 0);
  return page.evaluate(() => ({
    fcp: performance.getEntriesByName("first-contentful-paint")[0].startTime,
    ttfb: performance.getEntriesByType("navigation")[0].responseStart,
  }));
}

async function readPages(page, repo) {
  return page.evaluate(async api => {
    const samples = { repository: [], issue: [], eventHistory: [] };
    let history;
    const paths = { repository: "", issue: "/issues/1", eventHistory: "/events/history?limit=200" };
    for (let i = -3; i < 100; i++) {
      for (const [name, path] of Object.entries(paths)) {
        const start = performance.now();
        const response = await fetch(api + path, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
        if (response.status !== 200) throw new Error(`${name} HTTP ${response.status}`);
        const body = await response.json();
        const elapsed = performance.now() - start;
        if (name === "repository" && body.data.repository.name !== "web-p0") throw new Error("Unexpected repository");
        if (name === "issue" && (body.data.item.title !== "Live P0 acceptance" || body.data.comments.length !== 50)) throw new Error("Missing issue or comment page");
        if (name === "eventHistory") {
          const ids = body.data.events.map(e => e.id);
          if (ids.length < 55 || ids.some((id, n) => n && BigInt(id) <= BigInt(ids[n - 1])) ||
              !body.meta.epoch || ids.at(-1) !== body.meta.nextAfter || history && history.after !== body.meta.nextAfter) throw new Error("Unstable history");
          history = { length: ids.length, after: body.meta.nextAfter, epoch: body.meta.epoch };
        }
        if (i >= 0) samples[name].push(elapsed);
      }
    }
    return { samples, history };
  }, repo);
}

// 浏览器端单调时钟。从发起写入到收到对应的 SSE 帧，以及离线写入后重新开流到重播完成。
async function events(page, repo, history, count, replay, interval = 0) {
  return page.evaluate(async ({ api, epoch, after, count, replay, interval }) => {
    const csrf = (await (await fetch("/api/auth/csrf", { signal: AbortSignal.timeout(10_000) })).json()).data.token;
    const samples = [];
    const ids = [];
    const post = async () => {
      const text = `SSE performance ${crypto.randomUUID()}`;
      const response = await fetch(api + "/issues/1/comments", {
        method: "POST", headers: { "content-type": "application/json", "x-csrf-token": csrf, "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify({ body: text }), signal: AbortSignal.timeout(10_000),
      });
      if (response.status !== 201 || (await response.json()).data.comment.body !== text) throw new Error(`Comment HTTP ${response.status}`);
    };
    if (replay) await post();
    const start = performance.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000 + count * interval);
    try {
      const response = await fetch(api + "/events?" + new URLSearchParams({ epoch }), {
        headers: { "Last-Event-ID": after }, signal: controller.signal,
      });
      if (response.status !== 200 || !response.headers.get("content-type")?.includes("text/event-stream")) throw new Error(`SSE HTTP ${response.status}`);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = "";
      async function receive() {
        for (;;) {
          const end = pending.indexOf("\n\n");
          if (end >= 0) {
            const frame = pending.slice(0, end);
            pending = pending.slice(end + 2);
            if (frame.startsWith(":")) continue;
            const match = /^event: opengit\.event\nid: (\d+)\ndata: (.+)$/.exec(frame);
            if (!match) throw new Error("Unexpected SSE frame");
            const event = JSON.parse(match[2]);
            if (match[1] !== event.id || BigInt(event.id) <= BigInt(after) || event.action !== "comment" ||
                event.number !== "1" || event.actor !== "alice" || "detail" in event) throw new Error("Unexpected SSE content or order");
            after = event.id;
            ids.push(after);
            return performance.now();
          }
          const chunk = await reader.read();
          if (chunk.done) throw new Error("SSE closed before delivery");
          pending += decoder.decode(chunk.value, { stream: true });
          if (pending.length > 65_536) throw new Error("SSE frame too long");
        }
      }
      for (let i = 0; i < count; i++) {
        if (interval) await new Promise(resolve => setTimeout(resolve, interval));
        const sent = replay ? start : performance.now();
        const [received] = await Promise.all([receive(), replay ? null : post()]);
        samples.push(received - sent);
      }
      return { after, samples, ids };
    } finally {
      clearTimeout(timeout);
      controller.abort();
    }
  }, { api: repo, epoch: history.epoch, after: history.after, count, replay, interval });
}

// 一轮保持连接约一分钟。离线再写一条，按已确认的游标重播，并与历史逐项比对。
async function streamSoak(page, repo, waitForRelease) {
  await page.goto("/api/live");
  const history = async cursor => {
    const response = await page.request.get(repo + "/events/history?" + new URLSearchParams({ limit: "200", ...cursor }));
    assert.equal(response.status(), 200);
    return response.json();
  };
  const initial = await history({});
  const cursor = { after: initial.meta.nextAfter, epoch: initial.meta.epoch };
  assert.ok(cursor.after && cursor.epoch && initial.data.events.length < 200);
  const rounds = [];
  const start = performance.now();
  while (performance.now() - start < 7_200_000) {
    const live = await events(page, repo, cursor, 6, false, 10_000);
    await waitForRelease();
    const replay = await events(page, repo, { ...cursor, after: live.after }, 1, true);
    await waitForRelease();
    const backfill = await history(cursor);
    assert.equal(backfill.meta.epoch, cursor.epoch);
    assert.deepEqual(backfill.data.events.map(event => event.id), [...live.ids, ...replay.ids]);
    assert.equal(backfill.meta.nextAfter, replay.after);
    cursor.after = replay.after;
    rounds.push({ elapsedMs: performance.now() - start, after: cursor.after, deliveryMs: live.samples, replayMs: replay.samples[0] });
    console.log("SSE history verified", rounds.length, cursor.after);
  }
  return { epoch: cursor.epoch, lastEventId: cursor.after, activeStreamsAfterCancel: 0,
    elapsedMs: performance.now() - start, eventsVerified: rounds.length * 7, rounds };
}

export async function measurePerformance({ origin, repository, token, waitForRelease, restartWeb, restartCore, soak = false }) {
  const browser = await chromium.launch();
  const start = performance.now();
  try {
    const context = await browser.newContext({ baseURL: origin, ignoreHTTPSErrors: true, locale: "en-US", viewport: { width: 1440, height: 900 } });
    const csrf = (await (await context.request.get("/api/auth/csrf")).json()).data.token;
    const login = await context.request.post("/api/auth/session", { headers: { origin, "x-csrf-token": csrf }, data: { token } });
    assert.equal(login.status(), 200);
    assert.equal((await login.json()).data.login, "alice");
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    const repo = `/api/repos/${repository}`;
    if (soak) return await streamSoak(page, repo, waitForRelease);
    const cold = await home(page);
    const loads = [];
    for (let i = 0; i < 20; i++) loads.push(await home(page));
    const { samples, history } = await readPages(page, repo);
    samples.homeFcp = loads.map(row => row.fcp);
    samples.homeTtfb = loads.map(row => row.ttfb);
    const live = await events(page, repo, history, 20, false);
    history.after = live.after;
    samples.sseDelivery = live.samples;
    await waitForRelease();
    samples.sseReplay = [];
    async function reconnect() {
      const result = await events(page, repo, history, 1, true);
      history.after = result.after;
      await waitForRelease();
      return result.samples[0];
    }
    for (let i = 0; i < 20; i++) samples.sseReplay.push(await reconnect());
    const restarts = {};
    for (const [name, restart] of Object.entries({ web: restartWeb, core: restartCore })) {
      const before = performance.now();
      await restart();
      const readyMs = performance.now() - before;
      const replayMs = await reconnect();
      restarts[name] = { readyMs, replayMs };
    }
    const backfill = await context.request.get(repo + "/events/history?limit=200");
    assert.equal(backfill.status(), 200);
    const final = await backfill.json();
    assert.equal(final.data.events.length, history.length + 42);
    assert.equal(final.meta.epoch, history.epoch);
    assert.equal(final.meta.nextAfter, history.after);
    const latencyMs = Object.fromEntries(Object.entries(samples).map(([name, series]) => [name, summary(series)]));
    console.table(latencyMs);
    return {
      node: process.version, chromium: browser.version(), os: process.platform, arch: process.arch, latencyMs, samplesMs: samples, cold,
      historySize: history.length, epoch: history.epoch, lastEventId: history.after,
      eventsVerified: 42, activeStreamsAfterCancel: 0, restarts, elapsedMs: performance.now() - start,
    };
  } finally { await browser.close(); }
}
