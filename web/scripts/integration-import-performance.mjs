/**
 * [INPUT]: 一次性 TLS、真实导入进程、临时 Web 与 Core 数据库、隔离的两个测试账号和可选的未过期会话占位行。
 * [OUTPUT]: 逐档并发读取的脱敏耗时、HTTP 错误、发布时长估计、Chromium 进度卡片、引用和 Git 完整性核验结果。
 * [POS]: 仅由本地验收入口调用。使用固定生成的 Git 历史并通过回环自建 GitLab 导入。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "undici";
import { chromium, request } from "@playwright/test";

const levels = [8, 32, 64];
const routes = ["detail", "list", "active", "repository"];
const round = value => Number(value.toFixed(2));

// 固定时间、内容、分支位置和 Git 对象 ID，重复测量时可比较预检摘要。
// 四轮修改 6,000 个文件。通过 fast-import 流式生成，避免同时持有数百 MiB。
async function* history() {
  for (let commit = 0; commit < 1000; commit++) {
    let batch = "commit refs/heads/trunk\ncommitter Load <load@example.test> " + (1700000000 + commit) + " +0000\ndata 4\nload\n";
    for (let file = 0; file < 24; file++) {
      const id = 24 * commit + file;
      const content = ("// revision " + id + "\n").padEnd(16383, "int n = 1; // sample code\n") + "\n";
      batch += "M 100644 inline src/" + (id % 100) + "/file" + (id % 6000) + ".java\ndata 16384\n" + content + "\n";
    }
    yield batch + "\n";
    if (commit < 920 && commit % 20 === 0) yield "reset refs/heads/topic-" + commit + "\nfrom refs/heads/trunk\n\n";
  }
  yield "done\n";
}

export async function createLargeRepository(source, env) {
  console.log("Generating disposable large GitLab repository.");
  execFileSync("git", ["init", "-q", "--bare", "--template=", "-b", "trunk", source], { env });
  const child = spawn("git", ["fast-import", "--quiet", "--done"], {
    cwd: source, env, stdio: ["pipe", "ignore", "inherit"], timeout: 120_000,
  });
  const [[code]] = await Promise.all([once(child, "close"), pipeline(history(), child.stdin)]);
  assert.equal(code, 0, "Could not create large Git repository");
}

function refs(directory, env) {
  return execFileSync("git", ["for-each-ref", "--format=%(refname) %(objectname)"], {
    cwd: directory, env, encoding: "utf8", timeout: 10_000,
  }).trim().split("\n").sort();
}

async function login(ctx, origin, token) {
  const api = async (url, data, expected = 200) => {
    const headers = {};
    if (data) {
      headers.origin = origin;
      headers["x-csrf-token"] = (await (await ctx.get("/api/auth/csrf")).json()).data.token;
      if (url.startsWith("/api/imports")) headers["idempotency-key"] = randomUUID();
    }
    const response = await ctx.fetch(url, { method: data ? "POST" : "GET", headers, data });
    assert.equal(response.status(), expected, url + " HTTP " + response.status());
    const json = await response.json();
    await response.dispose();
    return json.data;
  };
  await api("/api/auth/session", { token });
  const session = (await ctx.storageState()).cookies.find(c => c.name === "__Host-opengit_session");
  assert.ok(session);
  return { api, cookie: session.name + "=" + session.value };
}

function summarize(samples) {
  const durations = samples.map(sample => sample.ms).sort((a, b) => a - b);
  const rank = p => durations[Math.ceil(durations.length * p / 100) - 1] ?? null;
  const errors = {};
  for (const { error } of samples) if (error) errors[error] = (errors[error] ?? 0) + 1;
  const failed = Object.values(errors).reduce((a, b) => a + b, 0);
  return { count: samples.length, failed, errors, p50: rank(50), p95: rank(95), p99: rank(99), max: rank(100) };
}

async function sample(pool, route, endpoint, cookie, id) {
  try {
    const response = await pool.request({
      path: endpoint, method: "GET", headers: { cookie }, signal: AbortSignal.timeout(12_000),
    });
    const data = await response.body.json();
    if (response.statusCode !== 200) return response.statusCode + "/" + (data.error?.code ?? "HTTP");
    if (route === "detail") assert.equal(data.data.job.id, id);
    if (route === "list") {
      assert.equal(data.data.jobs.filter(job => job.id === id).length, 1);
      if (data.data.enabled !== true) return "workerUnavailable";
    }
    if (route === "active") assert.ok(data.data.jobs.every(job => job.owner === "alice"));
    if (route === "repository") assert.equal(data.data.repository.name, "web-p0");
  } catch (error) { return error.name; }
}

async function load({ db, pool, owner, reader, id, run }) {
  const paths = ["/api/imports/" + id, "/api/imports", "/api/imports/active", "/api/repos/alice/web-p0"];
  // 从独立只读连接观察任务阶段。进度接口超时时也可确认请求在何时发出。
  const state = db.prepare("SELECT json_extract(state,'$.state') AS stage FROM imports WHERE id=?");
  const started = performance.now();
  const deadline = started + 180_000;
  const samples = run.samples = [];
  const stages = run.stages = [];
  let finished;
  do {
    const now = performance.now();
    const { stage } = state.get(id);
    if (stage !== stages.at(-1)?.stage) {
      stages.push({ stage, atMs: round(now - started) });
      console.log("Import", run.concurrency, stage, stages.at(-1).atMs);
    }
    if (["done", "unknown", "failed", "cancelled", "conflict"].includes(stage)) finished ??= now;
    if (finished && now - finished >= 2000 || now >= deadline) break;
    await Promise.all(Array.from({ length: run.concurrency }, async (_, i) => {
      const index = i % routes.length;
      const route = routes[index];
      const start = performance.now();
      const error = await sample(pool, route, paths[index], route === "repository" ? reader.cookie : owner.cookie, id);
      samples.push({ route, stage, atMs: round(start - started), ms: round(performance.now() - start), error });
    }));
    await delay(Math.max(0, now + 250 - performance.now()));
  } while (true);
  run.elapsedMs = round(performance.now() - started);
  run.latencyMs = summarize(samples);
  run.requestsPerSecond = round(samples.length * 1000 / run.elapsedMs);
  run.byRoute = Object.fromEntries(routes.map(route => [route, summarize(samples.filter(s => s.route === route))]));
  run.publishing = summarize(samples.filter(s => s.stage === "publishing"));
  // 以相邻的阶段观测值估算时长，和发布期间各请求自身的延迟分开记录。
  const index = stages.findIndex(s => s.stage === "publishing");
  if (index >= 0 && stages[index + 1]) {
    run.observedPublishingMs = round(stages[index + 1].atMs - stages[index].atMs);
  }
  console.log("Import reads", run.concurrency, JSON.stringify(run.latencyMs), run.requestsPerSecond, "req/s");
  assert.ok(finished, "Large import timed out");
}

// 最高一档还从真实任务卡确认，另外记录浏览器自动轮询，避免把它混入合成流量。
async function confirmInBrowser(origin, primary, job, run, measure) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      baseURL: origin, ignoreHTTPSErrors: true, locale: "en-US", storageState: await primary.storageState(),
    });
    page.setDefaultTimeout(15_000);
    const path = "/api/imports/" + job.id;
    const card = page.getByRole("article", { name: job.owner + "/" + job.name, exact: true });
    await page.goto("/new/import?job=" + job.id);
    await card.getByText(job.snapshot.digest, { exact: false }).waitFor();
    const progress = run.browser = { polls: [], alert: false };
    page.on("response", response => {
      if (response.url() === origin + path && response.request().method() === "GET") progress.polls.push(response.status());
    });
    const [confirmed] = await Promise.all([
      page.waitForResponse(response => response.url() === origin + path + "/confirm" && response.request().method() === "POST"),
      card.getByRole("button", { name: "Confirm import", exact: true }).click(),
    ]);
    assert.equal(confirmed.status(), 202);
    const alert = card.getByRole("alert").waitFor({ timeout: 0 })
      .then(() => { progress.alert = true; }, () => {});
    await measure();
    await card.waitFor({ state: "detached" });
    await page.close();
    await alert;
    assert.ok(progress.polls.length && progress.polls.every(status => status === 200), "Browser progress request failed");
    assert.equal(progress.alert, false, "Progress card showed an error");
  } finally { await browser.close(); }
}

// 占位行模拟会话库体积，无有效密文或可用 Cookie。仅在临时库写入，计时窗口内不造数。
function seedSessions(temporary, count) {
  const db = new DatabaseSync(path.join(temporary, "session.sqlite"));
  try {
    const now = Date.now();
    db.prepare(`WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<?)
      INSERT INTO web_sessions (id_hash, login, payload, expires_at, idle_expires_at, created_at, last_seen_at)
      SELECT printf('%064x', n), 'load-' || n, zeroblob(160), ? + n, ? + n, ?, ? FROM ids`)
      .run(count, now + 30 * 86400_000, now + 7 * 86400_000, now, now);
  } finally { db.close(); }
}

export async function measureImportPerformance({ origin, alice, reader, base, token, source, env, temporary, coreDatabase, tls, report }) {
  const options = { baseURL: origin, ignoreHTTPSErrors: true, timeout: 15_000 };
  const primary = await request.newContext(options);
  const secondary = await request.newContext(options);
  const pool = new Pool(origin, { connections: Math.max(...levels), connect: { ca: await readFile(path.join(tls, "ca.crt")) } });
  const db = new DatabaseSync(path.join(temporary, "session.sqlite.imports"), { readOnly: true });
  try {
    const owner = await login(primary, origin, alice);
    const peer = await login(secondary, origin, reader);
    if (report.seededSessions) seedSessions(temporary, report.seededSessions);
    const { credentials } = await owner.api("/api/account/credentials", {
      label: "large", provider: "gitlab-self-managed", instance: base, token,
    }, 201);
    const expected = refs(source, env);
    assert.equal(expected.length, 47);
    const targets = new Map();
    for (const concurrency of levels) {
      const run = { concurrency };
      report.runs.push(run);
      const start = performance.now();
      const { job } = await owner.api("/api/imports", {
        owner: "alice", name: "large-" + concurrency, source: base + "/group/sub/repo", credentialId: credentials[0].id,
      }, 202);
      const url = "/api/imports/" + job.id;
      await peer.api(url, undefined, 404);
      let preview;
      do {
        await delay(200);
        preview = (await owner.api(url)).job;
      } while (["checking", "queued"].includes(preview.state) && performance.now() - start < 120_000);
      run.previewMs = round(performance.now() - start);
      assert.equal(preview.state, "ready", "Unexpected preview " + preview.state + "/" + preview.error);
      run.snapshot = preview.snapshot;
      assert.equal(preview.snapshot.branches, expected.length);
      assert.ok(preview.snapshot.objects >= 25000 && Number(preview.snapshot.bytes) >= 380 * 1024 * 1024);
      const measure = () => load({ pool, db, owner, reader: peer, id: job.id, run });
      if (concurrency === levels.at(-1)) {
        await confirmInBrowser(origin, primary, preview, run, measure);
      } else {
        await owner.api(url + "/confirm", { version: preview.version, digest: preview.snapshot.digest }, 202);
        await measure();
      }
      const done = (await owner.api(url)).job;
      run.terminal = { state: done.state, gitVerified: done.gitVerified, attempts: done.attempts, error: done.error };
      if (done.repoId) {
        assert.match(done.repoId, /^[a-f0-9]{32}$/);
        const target = path.join(coreDatabase.config.OPENGIT_DATA, "repos", done.repoId);
        targets.set(run, target);
        const actual = refs(target, env);
        run.targetRefs = actual.length;
        run.verifiedRefs = expected.filter(ref => actual.includes(ref)).length;
      }
      console.log("Import result", concurrency, done.state, done.error ?? "", run.verifiedRefs, "verified refs");
      await peer.api(url, undefined, 404);
    }
    if (report.seededSessions) {
      const sessions = new DatabaseSync(path.join(temporary, "session.sqlite"), { readOnly: true });
      try {
        report.remainingSessions = sessions.prepare("SELECT count(*) AS n FROM web_sessions WHERE login GLOB 'load-*'").get().n;
        assert.equal(report.remainingSessions, report.seededSessions);
      } finally { sessions.close(); }
    }
    for (const run of report.runs) {
      assert.deepEqual(run.terminal, { state: "done", gitVerified: true, attempts: 1, error: undefined });
      assert.equal(run.targetRefs, expected.length);
      assert.equal(run.verifiedRefs, expected.length);
      assert.ok(run.publishing.count, "Missed publishing window");
      assert.ok(run.observedPublishingMs > 0, "Missing publishing duration");
      assert.equal(run.latencyMs.failed, 0, "Import read failures at concurrency " + run.concurrency);
      assert.ok(run.latencyMs.max < 5000, "Read exceeded the 5 s Web RPC deadline");
      // 全档计时结束后再读回所有对象，避免影响下一档。
      execFileSync("git", ["fsck", "--full", "--strict", "--no-progress"], {
        cwd: targets.get(run), env, timeout: 120_000,
      });
      run.fsck = true;
    }
  } finally {
    db.close();
    await Promise.all([pool.close(), primary.dispose(), secondary.dispose()]);
  }
}
