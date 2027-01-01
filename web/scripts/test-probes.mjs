/**
 * [INPUT]: 当前 Web 生产构建、Node.js 与本次临时目录。
 * [OUTPUT]: 存活与就绪探针的远端模式启动配置、密钥、CA、数据库损坏和写锁故障回归。
 * [POS]: 不连接已有服务的发布检查，真实上游就绪由隔离集成入口验证。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temporary = await mkdtemp(path.join(os.tmpdir(), "opengit-web-probes-"));
const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  !/^(?:OPENGIT_|WEB_|GRPC_|GIT_|NODE_ENV$|NODE_EXTRA_CA_CERTS$)/.test(name),
));
const key = randomBytes(32).toString("base64");
let child;

async function port() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const number = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return number;
}
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const current = child;
  current.kill("SIGTERM");
  await new Promise(resolve => {
    const timeout = setTimeout(() => current.kill("SIGKILL"), 3_000);
    current.once("close", () => { clearTimeout(timeout); resolve(); });
  });
}
async function checkFailure(origin, expected = "UPSTREAM_UNAVAILABLE") {
  const live = await fetch(`${origin}/api/live`, { signal: AbortSignal.timeout(5_000) });
  assert.equal(live.status, 200);
  assert.deepEqual((await live.json()).data, { live: true });
  const response = await fetch(`${origin}/api/ready`, { signal: AbortSignal.timeout(8_000) });
  assert.equal(response.status, 503);
  assert.match(response.headers.get("cache-control"), /no-store/);
  const body = await response.json();
  assert.deepEqual(body.error, { code: expected, message: "Web readiness is unavailable.", requestId: body.error.requestId, retryable: true });
  assert.equal(typeof body.error.requestId, "string");
}

try {
  const closedPort = await port();
  const corrupt = path.join(temporary, "corrupt.sqlite");
  await writeFile(corrupt, "This is not a SQLite database.\n", { mode: 0o600 });
  const directory = path.join(temporary, "not-a-database");
  await mkdir(directory);
  const cases = [
    { name: "missing-upstream", env: { OPENGIT_GRPC_TARGET: "" }, code: "CONFIG_MISSING" },
    { name: "invalid-session-key", env: { WEB_SESSION_KEY: "invalid" } },
    { name: "missing-session-key", env: { WEB_SESSION_KEY: "" } },
    { name: "database-is-directory", env: { WEB_SESSION_DB: directory } },
    { name: "corrupt-database", env: { WEB_SESSION_DB: corrupt } },
    { name: "unreadable-ca", env: { OPENGIT_GRPC_CA_FILE: path.join(temporary, "missing-ca.crt") } },
    { name: "upstream-offline", env: {} },
    { name: "database-write-lock", env: {}, lock: true },
    { name: "cold-database-write-lock", env: {}, coldLock: true },
  ];
  for (const scenario of cases) {
    const number = await port();
    const origin = `http://127.0.0.1:${number}`;
    const database = path.join(temporary, `${scenario.name}.sqlite`);
    child = spawn(process.execPath, [path.join(web, "node_modules/next/dist/bin/next"), "start", "--hostname", "127.0.0.1", "--port", String(number)], {
      cwd: web, stdio: "ignore", env: {
        ...environment, NODE_ENV: "production", OPENGIT_WEB_DATA_SOURCE: scenario.coldLock ? "fixtures" : "remote",
        NEXT_TELEMETRY_DISABLED: "1", WEB_ORIGIN: origin,
        WEB_SESSION_KEY: key, WEB_SESSION_DB: database, OPENGIT_GRPC_TARGET: `127.0.0.1:${closedPort}`,
        OPENGIT_GRPC_TLS: "true", OPENGIT_PROTO_FILE: path.join(web, "../proto/opengit.proto"), ...scenario.env,
      },
    });
    let started = false;
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && child.exitCode === null) {
      try { started = (await fetch(`${origin}/api/live`, { signal: AbortSignal.timeout(1_000) })).status === 200; } catch { /* 启动窗口。 */ }
      if (started) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(started, `Web startup failed for ${scenario.name}`);
    if (scenario.coldLock) {
      const store = new DatabaseSync(database);
      try {
        store.exec("BEGIN IMMEDIATE");
        const before = Date.now();
        await checkFailure(origin);
        assert.ok(Date.now() - before < 3_000, "Cold readiness must bound SQLite initialization waits.");
        assert.equal(store.prepare("SELECT name FROM sqlite_master WHERE name='web_sessions'").get(), undefined);
        store.exec("ROLLBACK");
        await checkFailure(origin);
        assert.equal(store.prepare("SELECT name FROM sqlite_master WHERE name='web_sessions'").get()?.name, "web_sessions", "Readiness must retry schema initialization after a cold lock is released.");
      } finally {
        try { store.exec("ROLLBACK"); } catch { /* 测试已释放事务。 */ }
        store.close();
      }
    } else await checkFailure(origin, scenario.code);
    if (scenario.lock) {
      const store = new DatabaseSync(database);
      try {
        store.exec("BEGIN IMMEDIATE");
        const before = Date.now();
        await checkFailure(origin);
        assert.ok(Date.now() - before < 3_000, "Readiness must bound SQLite write-lock waits.");
      } finally { store.exec("ROLLBACK"); store.close(); }
      await checkFailure(origin);
    }
    await stop();
    console.log(`Probe regression passed for ${scenario.name}`);
  }
} finally {
  await stop();
  await rm(temporary, { recursive: true, force: true });
}
