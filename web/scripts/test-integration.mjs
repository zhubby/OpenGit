/**
 * [INPUT]: 本机 Rust/Node 工具链、OpenSSL 和 Playwright Chromium。
 * [OUTPUT]: 隔离 TLS OpenGit 的真实 P0 测试、脱敏报告与自动清理结果，清理失败返回非零。
 * [POS]: 临时实例验收入口，仅创建回环服务和一次性数据，不读取已有登录配置。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.dirname(web);
const reportDirectory = path.join(web, "playwright-report", `integration-local-${new Date().toISOString().replaceAll(/[:.]/g, "-")}`);
const temporary = await mkdtemp(path.join(os.tmpdir(), "opengit-web-integration-"));
const processes = new Set();
const secrets = new Set();
const knownEnvironment = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  !/^(?:OPENGIT_|WEB_|GRPC_|GIT_|NODE_ENV$|NODE_EXTRA_CA_CERTS$)/.test(name),
));
const env = { ...knownEnvironment, OPENGIT_CONFIG_DIR: path.join(temporary, "cli") };
const report = { startedAt: new Date().toISOString(), status: "running", repository: "alice/web-p0", tls: true, secureCookies: true, cleanup: false };
let proxy;
let ownerEnv;
let minted;
let interrupted = false;

function redact(value) {
  let text = String(value);
  for (const secret of secrets) if (secret) text = text.replaceAll(secret, "[REDACTED]");
  return text.replaceAll(temporary, "[temporary]");
}

function cleanupFailure(error) {
  const message = redact(error instanceof Error ? error.message : String(error));
  (report.cleanupErrors ??= []).push(message);
  report.status = "failed";
  process.exitCode = 1;
  console.error(`Cleanup failed: ${message}`);
}

function stop(child, signal = "SIGTERM") {
  try { process.kill(process.platform === "win32" ? child.pid : -child.pid, signal); }
  catch { /* 进程或其进程组已经退出。 */ }
}

async function command(executable, args, options = {}) {
  if (interrupted && !options.cleanup) throw new Error("Acceptance interrupted.");
  const child = spawn(executable, args, { cwd: options.cwd ?? root, env: options.env ?? env, stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32" });
  processes.add(child);
  const chunks = [];
  child.stdout.on("data", chunk => chunks.push(chunk));
  child.stderr.on("data", chunk => chunks.push(chunk));
  let forceTimeout;
  const timeout = setTimeout(() => {
    stop(child);
    forceTimeout = setTimeout(() => stop(child, "SIGKILL"), 5_000);
  }, options.timeout ?? 120_000);
  const result = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal }));
    child.stdin.end(options.input ?? "");
  }).finally(() => { clearTimeout(timeout); clearTimeout(forceTimeout); processes.delete(child); });
  const output = Buffer.concat(chunks).toString("utf8");
  if (options.log) await writeFile(path.join(reportDirectory, options.log), redact(output));
  if (result.code !== 0 && !options.allowFailure) throw new Error(`${path.basename(executable)} ${args[0] ?? ""} failed (${result.code ?? result.signal}).\n${redact(output).slice(-8_000)}`);
  return { ...result, output };
}

async function port() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => { listener.once("error", reject); listener.listen(0, "127.0.0.1", resolve); });
  const value = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  return value;
}

function daemon(executable, args, environment) {
  const child = spawn(executable, args, { cwd: web, env: environment, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
  processes.add(child);
  const chunks = [];
  child.stdout.on("data", chunk => chunks.push(chunk));
  child.stderr.on("data", chunk => chunks.push(chunk));
  child.once("error", error => chunks.push(Buffer.from(String(error))));
  return { child, output: () => redact(Buffer.concat(chunks).toString("utf8")) };
}

async function ready(check, process, description) {
  const deadline = Date.now() + 40_000;
  while (Date.now() < deadline) {
    if (interrupted) throw new Error("Acceptance interrupted.");
    if (process.child.exitCode !== null) throw new Error(`${description} stopped.\n${process.output()}`);
    try { if (await check()) return; } catch { /* 启动窗口内重试，超时保留脱敏服务日志。 */ }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error(`${description} did not become ready.\n${process.output()}`);
}

const binary = name => path.join(root, "target", "release", name);
const og = async (args, options = {}) => command(binary("og"), args, { ...options, env: options.env ?? ownerEnv });
const jsonOg = async (args, options = {}) => JSON.parse((await og([...args, "--json"], options)).output);

for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
  interrupted = true;
  for (const child of processes) stop(child);
});

const logs = [];
try {
  await mkdir(reportDirectory, { recursive: true });
  if (!process.argv.includes("--skip-build")) {
    console.log("Building OpenGit and the production Web application.");
    await command("cargo", ["build", "--locked", "--release", "--bins"], { timeout: 600_000, log: "rust-build.log" });
    await command("npm", ["run", "build"], { cwd: web, timeout: 300_000, log: "web-build.log" });
  }
  console.log("Preparing isolated TLS, short-lived token and repository fixtures.");
  const tls = path.join(temporary, "tls");
  await command("sh", [path.join(root, "deploy", "init-local.sh"), tls], { log: "tls-setup.log" });
  const bootstrap = (await readFile(path.join(tls, "bootstrap"), "utf8")).trim();
  secrets.add(bootstrap);
  const server = daemon(binary("opengit"), [], {
    ...env, OPENGIT_DATABASE: "sqlite", OPENGIT_DATA: path.join(temporary, "data"),
    OPENGIT_LISTEN: "127.0.0.1:0", OPENGIT_CERT: path.join(tls, "tls.crt"), OPENGIT_KEY: path.join(tls, "tls.key"),
    OPENGIT_BOOTSTRAP_FILE: path.join(tls, "bootstrap"),
  });
  logs.push(["opengit.log", server]);
  await ready(async () => /^opengit 127\.0\.0\.1:\d+/m.test(server.output()), server, "OpenGit");
  const host = /^opengit (127\.0\.0\.1:\d+)/m.exec(server.output())[1];
  ownerEnv = { ...env, OPENGIT_HOST: host, OPENGIT_CA: path.join(tls, "ca.crt") };
  await og(["auth", "activate", "alice"], { input: bootstrap });
  const ownerSession = JSON.parse(await readFile(path.join(temporary, "cli", "session.json"), "utf8"));
  secrets.add(ownerSession.token);
  const tokenFile = path.join(temporary, "web.token");
  minted = await jsonOg(["auth", "token", "create", "web-p0-acceptance", "--role", "5", "--ttl", "3600", "--output", tokenFile]);
  const token = (await readFile(tokenFile, "utf8")).trim();
  secrets.add(token);

  await og(["repo", "create", "web-p0", "--description", "Disposable real Web acceptance repository"]);
  const fixtures = {
    "README.md": "# OpenGit live P0\n\nReal upstream integration fixture.\n",
    "src/example.txt": "main branch content\n",
    "docs/中文说明.md": "真实 OpenGit 中文路径\n",
  };
  const mappings = [];
  for (const [name, content] of Object.entries(fixtures)) {
    const source = path.join(temporary, "fixture", name);
    await mkdir(path.dirname(source), { recursive: true });
    await writeFile(source, content, { mode: 0o600 });
    mappings.push("--put", `${name}=${source}`);
  }
  const main = await jsonOg(["commit", "create", "-R", report.repository, "--branch", "main", "--expected", "", "--message", "Prepare real Web P0 fixture", ...mappings]);
  await og(["branch", "create", "feature/web-p0", "-R", report.repository, "--from", main.oid]);
  const featureFile = path.join(temporary, "feature.txt");
  await writeFile(featureFile, "feature branch content\n", { mode: 0o600 });
  const feature = await jsonOg(["commit", "create", "-R", report.repository, "--branch", "feature/web-p0", "--expected", main.oid, "--message", "Prepare alternate branch", "--put", `src/example.txt=${featureFile}`]);
  const issue = await jsonOg(["issue", "create", "-R", report.repository, "--title", "Live P0 acceptance", "--body", "Real OpenGit Issue fixture for browser acceptance."]);
  report.fixtures = { mainOid: main.oid, featureOid: feature.oid, issue: String(issue.number), paths: Object.keys(fixtures) };

  const backendPort = await port();
  const key = randomBytes(32).toString("base64");
  secrets.add(key);
  proxy = https.createServer({ cert: await readFile(path.join(tls, "tls.crt")), key: await readFile(path.join(tls, "tls.key")) }, (request, response) => {
    const upstream = http.request({ hostname: "127.0.0.1", port: backendPort, path: request.url, method: request.method, headers: { ...request.headers, "x-forwarded-proto": "https" } }, incoming => {
      response.writeHead(incoming.statusCode ?? 502, incoming.headers);
      incoming.pipe(response);
    });
    upstream.on("error", () => { if (!response.headersSent) response.writeHead(502); response.end(); });
    request.on("aborted", () => upstream.destroy());
    response.on("close", () => upstream.destroy());
    request.pipe(upstream);
  });
  await new Promise((resolve, reject) => { proxy.once("error", reject); proxy.listen(0, "127.0.0.1", resolve); });
  const origin = `https://127.0.0.1:${proxy.address().port}`;
  const webEnv = {
    ...env, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", OPENGIT_WEB_DATA_SOURCE: "remote",
    OPENGIT_GRPC_TARGET: host, OPENGIT_GRPC_TLS: "true", OPENGIT_GRPC_SERVER_NAME: "localhost",
    OPENGIT_GRPC_CA_FILE: path.join(tls, "ca.crt"), OPENGIT_PROTO_FILE: path.join(root, "proto", "opengit.proto"),
    WEB_SESSION_KEY: key, WEB_SESSION_DB: path.join(temporary, "session.sqlite"), WEB_ORIGIN: origin,
    OPENGIT_WEB_API_ORIGIN: `http://127.0.0.1:${backendPort}`,
  };
  const next = daemon(process.execPath, [path.join(web, "node_modules", "next", "dist", "bin", "next"), "start", "--hostname", "127.0.0.1", "--port", String(backendPort)], webEnv);
  logs.push(["web.log", next]);
  await ready(async () => (await fetch(`http://127.0.0.1:${backendPort}/api/health`)).status === 200, next, "Web BFF");
  console.log("Running live API and browser acceptance against the disposable repository.");
  const result = await command("npm", ["run", "test:integration", "--", "--reporter=list,json", "--output", path.join(temporary, "test-results")], {
    cwd: web, timeout: 300_000, allowFailure: true, log: "playwright.log",
    env: {
      ...webEnv, NODE_EXTRA_CA_CERTS: path.join(tls, "ca.crt"), OPENGIT_TEST_URL: origin,
      OPENGIT_TEST_TOKEN: token, OPENGIT_TEST_REPO: report.repository,
      OPENGIT_TEST_ALLOW_WRITES: "1", OPENGIT_TEST_REQUIRE_LIVE: "1", OPENGIT_TEST_HTTPS: "true",
      OPENGIT_TEST_ALTERNATE_REF: "feature/web-p0",
      PLAYWRIGHT_JSON_OUTPUT_FILE: path.join(temporary, "playwright.json"),
    },
  });
  console.log(redact(result.output));
  const artifacts = path.join(temporary, "test-results");
  for (const entry of await readdir(artifacts, { recursive: true }).catch(() => [])) {
    if (!entry.endsWith("error-context.md")) continue;
    const output = path.join(reportDirectory, "errors", entry);
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, redact(await readFile(path.join(artifacts, entry), "utf8")));
  }
  const results = JSON.parse(await readFile(path.join(temporary, "playwright.json"), "utf8"));
  await writeFile(path.join(reportDirectory, "playwright.json"), redact(JSON.stringify(results, null, 2)));
  report.tests = results.stats;
  if (result.code !== 0 || results.stats?.skipped > 0 || results.stats?.unexpected > 0 || results.stats?.flaky > 0 || results.stats?.expected !== 9) throw new Error("All nine live integration tests must pass with zero skipped, unexpected or flaky tests.");
  report.status = "passed";
} catch (error) {
  report.status = "failed";
  report.error = redact(error instanceof Error ? error.message : String(error));
  console.error(report.error);
  process.exitCode = 1;
} finally {
  try {
    if (ownerEnv && minted?.id) {
      try { await og(["auth", "token", "revoke", minted.id, "--yes"], { cleanup: true }); report.tokenRevoked = true; }
      catch (error) { report.tokenRevoked = false; cleanupFailure(error); }
    }
    for (const child of processes) stop(child);
    await Promise.all([...processes].map(child => new Promise(resolve => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve();
      const timer = setTimeout(() => { stop(child, "SIGKILL"); resolve(); }, 5_000);
      child.once("close", () => { clearTimeout(timer); resolve(); });
    })));
    if (proxy) { proxy.closeAllConnections(); await new Promise(resolve => proxy.close(resolve)); }
    for (const [name, daemon] of logs) await writeFile(path.join(reportDirectory, name), daemon.output());
  } catch (error) {
    cleanupFailure(error);
  } finally {
    try { await rm(temporary, { recursive: true, force: true }); report.cleanup = true; }
    catch (error) { cleanupFailure(error); }
    report.finishedAt = new Date().toISOString();
    await writeFile(path.join(reportDirectory, "summary.json"), JSON.stringify(report, null, 2) + "\n");
    console.log(`Sanitized acceptance report saved to ${reportDirectory}`);
  }
}
