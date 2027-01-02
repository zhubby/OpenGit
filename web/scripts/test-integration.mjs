/**
 * [INPUT]: 本机 Rust/Node 工具链、可选的固定候选程序目录、可选隔离 PostgreSQL、OpenSSL、OpenSSH、mdBook 产物、Playwright Chromium、支持注入会话过期的临时 Web 和多用户验收套件。
 * [OUTPUT]: Core 摘要、Web 构建标识、可选的大仓导入并发读取、Web 性能与事件恢复基线、个人和组织项目范围、真实看板和游标续页、建仓幂等与请求标识、评审通知、撤回展示、第三方凭证配置、自建 GitLab HTTP 直接导入、Git/LFS/历史迁入、提交历史与差异、多仓保存与符号检索、签名 Webhook、Wiki 历史恢复与讨论区读写、国际化专项、议题回复、依赖选项、富文本、标签弹窗与指派下拉、README 渲染、源码高亮、HTTPS 与 SSH 克隆、账号邮箱和密码、个人访问令牌、注册策略、邮箱验证、密码找回、TOTP、匿名 Git、探针、Admin 实例授权、运维弹窗与独立备份目录、系统配置热更新、临时本地目录与隔离 HTTPS 对象存储读写测试、部署配置与重启、管理目录分页、组织、仓库和项目管理、账号邮箱与用户生命周期、SMTP 弹窗和回环邮件投递、组织通知设置、仓库权限、个人星标、通知、个人设置、SSH 密钥及 SSE 共享、限流与故障的脱敏结果与清理。
 * [POS]: 临时实例验收入口，仅创建回环服务和一次性数据。大仓导入可选预置会话负载，SSE 持续负载与延迟基线分开记录。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */

import { spawn } from "node:child_process";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { acceptanceDatabase } from "./integration-database.mjs";
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { importFixture, checkCustomCredentialDialog } from "./integration-imports.mjs";
import { integrationControl } from "./integration-control.mjs";
import { integrationStreams } from "./integration-streams.mjs";
import { slowConsumerAcceptance } from "./integration-slow-consumer.mjs";

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.dirname(web);
const reportDirectory = path.join(web, "playwright-report", `integration-local-${new Date().toISOString().replaceAll(/[:.]/g, "-")}-${process.pid}`);
const temporary = await mkdtemp(path.join(os.tmpdir(), "opengit-web-integration-"));
const processes = new Set();
const secrets = new Set();
const knownEnvironment = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  !/^(?:OPENGIT_|WEB_|GRPC_|GIT_|NODE_ENV$|NODE_EXTRA_CA_CERTS$)/.test(name),
));
const env = { ...knownEnvironment, OPENGIT_CONFIG_DIR: path.join(temporary, "cli") };
const report = { startedAt: new Date().toISOString(), status: "running", repository: "alice/web-p0", tls: true, secureCookies: true, cleanup: false };
let proxy, fixture, receiver;
let ownerEnv;
let server;
let serverEnvironment;
const postgres = process.argv.includes("--postgres");
let coreDatabase;
let next;
const mintedTokens = [];
const userEnvironments = new Map();
const tokenFiles = {};
let control;
let upstreamStreams;
const proxyStreams = new Set();
let interrupted = false;

function redact(value) {
  let text = String(value);
  for (const secret of secrets) if (secret) text = text.replaceAll(secret, "[REDACTED]");
  return text.replaceAll(/og_(?:(?:email|reset)_)?[0-9a-f]{64}|og_challenge_[0-9a-f]{32}|security-secret-[0-9a-f]{32}/g, "[REDACTED]")
    .replaceAll(/\b[A-Z2-7]{32}\b|\b(?:[0-9A-F]{4}-){3}[0-9A-F]{4}\b/g, "[REDACTED]")
    .replaceAll(temporary, "[temporary]");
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

function daemon(executable, args, environment, cwd = web) {
  const child = spawn(executable, args, { cwd, env: environment, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
  processes.add(child);
  const chunks = [];
  child.stdout.on("data", chunk => chunks.push(chunk));
  child.stderr.on("data", chunk => chunks.push(chunk));
  child.once("error", error => chunks.push(Buffer.from(String(error))));
  return { child, output: () => redact(Buffer.concat(chunks).toString("utf8")) };
}

async function stopDaemon(instance) {
  if (!instance) return;
  stop(instance.child);
  await new Promise(resolve => {
    if (instance.child.exitCode !== null || instance.child.signalCode !== null) return resolve();
    const timer = setTimeout(() => { stop(instance.child, "SIGKILL"); }, 3_000);
    instance.child.once("close", () => { clearTimeout(timer); processes.delete(instance.child); resolve(); });
  });
}

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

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

const performanceRun = process.argv.includes("--performance");
const importPerformance = process.argv.includes("--import-performance");
const manySessions = process.argv.includes("--many-sessions");
const streamSoak = process.argv.includes("--sse-soak");
const securityOnly = process.argv.includes("--security-only");
const deploymentOnly = process.argv.includes("--deployment-only");
const i18nOnly = process.argv.includes("--i18n-only");
const projectsOnly = process.argv.includes("--projects-only");
const scopes = [securityOnly, deploymentOnly, i18nOnly, projectsOnly].filter(Boolean);
const focused = scopes.length > 0;
if (focused) report.scope = projectsOnly ? "projects" : i18nOnly ? "i18n" : deploymentOnly ? "deployment" : "security";
const i18nSuites = {
  "access-live.spec.ts": 1, "interaction-live.spec.ts": 2, "issues-live.spec.ts": 3,
  "knowledge-live.spec.ts": 3, "repositories-live.spec.ts": 1,
};
const configuredBin = performanceRun ? process.env.OPENGIT_PERF_BIN_DIR : process.env.OPENGIT_TEST_BIN_DIR;
const binaryDirectory = configuredBin && process.argv.includes("--skip-build")
  ? path.resolve(configuredBin) : path.join(root, "target", "release");
const binary = name => path.join(binaryDirectory, name);
const og = async (args, options = {}) => command(binary("og"), args, { ...options, env: options.env ?? ownerEnv });
const jsonOg = async (args, options = {}) => JSON.parse((await og([...args, "--json"], options)).output);

for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
  interrupted = true;
  for (const child of processes) stop(child);
});

const logs = [];
try {
  await mkdir(reportDirectory, { recursive: true });
  if (manySessions && !importPerformance) throw new Error("Use --many-sessions with --import-performance only.");
  if (importPerformance && (focused || performanceRun || process.argv.includes("--slow-consumer") || process.argv.includes("--imports-only"))) {
    throw new Error("Use --import-performance as a separate acceptance scope.");
  }
  if (streamSoak && (!performanceRun || process.argv.includes("--slow-consumer") || process.argv.includes("--imports-only"))) {
    throw new Error("Use --sse-soak with --performance only.");
  }
  if (focused && (scopes.length > 1 || performanceRun || process.argv.includes("--imports-only") || process.argv.includes("--slow-consumer"))) {
    throw new Error("Select one isolated acceptance scope.");
  }
  if ((configuredBin || (performanceRun && process.env.OPENGIT_PERF_WEB_DIR)) && !process.argv.includes("--skip-build")) {
    throw new Error("Explicit acceptance artifacts require --skip-build.");
  }
  if (!process.argv.includes("--skip-build")) {
    console.log("Building OpenGit and the production Web application.");
    await command("cargo", ["build", "--locked", "--release", "--bins"], { timeout: 600_000, log: "rust-build.log" });
    await command("npm", ["run", "build"], { cwd: web, timeout: 300_000, log: "web-build.log" });
  }
  console.log("Preparing isolated TLS, short-lived token and repository fixtures.");
  const tls = path.join(temporary, "tls");
  await command("sh", [path.join(root, "deploy", "init-local.sh"), tls], { log: "tls-setup.log" });
  const profiles = path.join(tls, "profiles");
  await mkdir(path.join(profiles, "next"), { recursive: true, mode: 0o700 });
  await cp(path.join(tls, "tls.crt"), path.join(profiles, "next", "cert.pem"));
  await cp(path.join(tls, "tls.key"), path.join(profiles, "next", "key.pem"));
  const bootstrap = (await readFile(path.join(tls, "bootstrap"), "utf8")).trim();
  secrets.add(bootstrap);
  const webhookSecret = randomBytes(32).toString("hex");
  secrets.add(webhookSecret);
  // 各资源前缀可同时探测一个随机 32 字节对象，未清理的对象会使验收失败。
  const probes = new Map();
  receiver = https.createServer({ cert: await readFile(path.join(tls, "tls.crt")), key: await readFile(path.join(tls, "tls.key")) }, async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const url = new URL(request.url, "https://localhost");
      const probe = /^\/opengit-test\/(issue-attachments|release-assets|lfs)\/[a-f0-9]{32}$/.exec(url.pathname);
      if (probe) {
        if (!url.searchParams.get("X-Amz-Signature")) return response.writeHead(403).end();
        const category = probe[1];
        const current = probes.get(category);
        if (request.method === "PUT" && body.length === 32 && !current) {
          probes.set(category, { key: url.pathname, body });
          return response.writeHead(200).end();
        }
        if (current?.key !== url.pathname) return response.writeHead(404).end();
        if (request.method === "GET") return response.writeHead(200).end(current.body);
        if (request.method === "DELETE") {
          probes.delete(category);
          return response.writeHead(204).end();
        }
        return response.writeHead(400).end();
      }
      const expected = Buffer.from("sha256=" + createHmac("sha256", webhookSecret).update(body).digest("hex"));
      const actual = Buffer.from(request.headers["x-hub-signature-256"] ?? "");
      const event = JSON.parse(body.toString(), (key, value, context) => key === "id" ? context.source : value);
      const valid = request.method === "POST" && request.url === `/hooks/${event.repo}`
        && actual.length === expected.length && timingSafeEqual(actual, expected)
        && request.headers["x-opengit-delivery"] === `${event.epoch}-${event.id}`
        && request.headers["x-opengit-event"] === "push" && event.action === "push"
        && JSON.parse(event.detail).key === "refs/heads/main";
      response.writeHead(valid ? 204 : 400).end();
    } catch { response.writeHead(400).end(); }
  });
  await new Promise((resolve, reject) => { receiver.once("error", reject); receiver.listen(0, "127.0.0.1", resolve); });
  const webhookOrigin = `https://localhost:${receiver.address().port}`;
  coreDatabase = acceptanceDatabase(temporary, env, postgres);
  report.database = coreDatabase.config.OPENGIT_DATABASE;
  const resourceDirectory = path.join(await realpath(temporary), "resources");
  await mkdir(resourceDirectory, { mode: 0o700 });
  const backupDirectory = path.join(temporary, "backups");
  await mkdir(backupDirectory, { mode: 0o700 });
  serverEnvironment = {
    ...env, ...coreDatabase.config, OPENGIT_BACKUP_DIR: backupDirectory, OPENGIT_TLS_PROFILES_DIR: profiles,
    OPENGIT_LISTEN: `127.0.0.1:${await port()}`, OPENGIT_CERT: path.join(tls, "tls.crt"), OPENGIT_KEY: path.join(tls, "tls.key"),
    OPENGIT_GIT_HTTP_LISTEN: `127.0.0.1:${await port()}`,
    OPENGIT_GIT_SSH_LISTEN: `127.0.0.1:${await port()}`,
    OPENGIT_S3_ALLOWED_ORIGINS: webhookOrigin, OPENGIT_S3_CA_FILE: path.join(tls, "ca.crt"),
    OPENGIT_WEBHOOK_ALLOWED_ORIGINS: webhookOrigin, OPENGIT_WEBHOOK_CA_FILE: path.join(tls, "ca.crt"),
    OPENGIT_BOOTSTRAP_FILE: path.join(tls, "bootstrap"),
    ...(process.argv.includes("--slow-consumer") || importPerformance ? { OPENGIT_RATE_PER_MINUTE: "0" } : {}),
  };
  server = daemon(binary("opengit"), [], serverEnvironment);
  logs.push(["opengit.log", server]);
  await ready(async () => /^opengit 127\.0\.0\.1:\d+/m.test(server.output()), server, "OpenGit");
  const host = /^opengit (127\.0\.0\.1:\d+)/m.exec(server.output())[1];
  ownerEnv = { ...env, OPENGIT_HOST: host, OPENGIT_CA: path.join(tls, "ca.crt") };
  await og(["auth", "activate", "alice", "--email", "alice@example.test"], { input: bootstrap });
  const ownerSession = JSON.parse(await readFile(path.join(temporary, "cli", "session.json"), "utf8"));
  secrets.add(ownerSession.token);
  const tokenFile = path.join(temporary, "web.token");
  const ttl = streamSoak ? "9000" : "3600";
  const minted = await jsonOg(["auth", "token", "create", "web-p0-acceptance", "--role", "5", "--ttl", ttl, "--output", tokenFile]);
  mintedTokens.push({ id: minted.id, env: ownerEnv });
  tokenFiles.alice = tokenFile;
  userEnvironments.set("alice", ownerEnv);
  secrets.add((await readFile(tokenFile, "utf8")).trim());
  const platformTokenFile = path.join(temporary, "platform-import.token");
  const platformToken = await jsonOg(["auth", "token", "create", "web-import-worker", "--role", "5", "--service", "--ttl", ttl, "--output", platformTokenFile]);
  mintedTokens.push({ id: platformToken.id, env: ownerEnv });
  secrets.add((await readFile(platformTokenFile, "utf8")).trim());

  for (const login of ["reader", "writer", "outsider"]) {
    const invitationFile = path.join(temporary, `${login}.invite`);
    await og(["auth", "invite", login, "--output", invitationFile]);
    const invitation = (await readFile(invitationFile, "utf8")).trim();
    secrets.add(invitation);
    const userEnv = { ...ownerEnv, OPENGIT_CONFIG_DIR: path.join(temporary, `cli-${login}`) };
    await og(["auth", "accept-invite", login, "--email", `${login}@example.test`], { env: userEnv, input: invitation });
    const credential = JSON.parse(await readFile(path.join(userEnv.OPENGIT_CONFIG_DIR, "session.json"), "utf8"));
    secrets.add(credential.token);
    userEnvironments.set(login, userEnv);
    const output = path.join(temporary, `${login}.token`);
    const issued = await jsonOg(["auth", "token", "create", "web-extended-acceptance", "--role", "5", "--ttl", ttl, "--output", output], { env: userEnv });
    secrets.add((await readFile(output, "utf8")).trim());
    mintedTokens.push({ id: issued.id, env: userEnv });
    tokenFiles[login] = output;
  }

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
  const secondRepository = "alice/web-other";
  await og(["repo", "create", "web-other", "--description", "Unaffected permission control repository"]);
  await og(["commit", "create", "-R", secondRepository, "--branch", "main", "--expected", "", "--message", "Prepare second repository", ...mappings]);
  await og(["issue", "create", "-R", secondRepository, "--title", "Other repository issue", "--body", "Independent permission boundary."]);
  await og(["repo", "grant", "reader", "-R", report.repository, "--role", "read"]);
  await og(["repo", "grant", "writer", "-R", report.repository, "--role", "write"]);
  await og(["repo", "grant", "reader", "-R", secondRepository, "--role", "read"]);
  await og(["api", "SetPreference", "--input", "-"], { env: userEnvironments.get("reader"), input: JSON.stringify({ repo: report.repository, watch: true }) });
  for (let index = 1; index <= 55; index++) await og(["issue", "comment", "1", "-R", report.repository, "--body", `Notification fixture ${index}`], { env: userEnvironments.get("writer") });
  report.fixtures = { ...report.fixtures, secondRepository, identities: ["alice", "reader", "writer", "outsider"], notificationCount: 55 };


  const backendPort = await port();
  const key = randomBytes(32).toString("base64");
  secrets.add(key);
  proxy = https.createServer({ cert: await readFile(path.join(tls, "tls.crt")), key: await readFile(path.join(tls, "tls.key")) }, (request, response) => {
    const stream = request.url?.includes("/events?") || request.url?.endsWith("/events");
    if (stream) { proxyStreams.add(response); response.on("close", () => proxyStreams.delete(response)); }
    const upstream = http.request({ hostname: "127.0.0.1", port: backendPort, path: request.url, method: request.method, headers: { ...request.headers, "x-forwarded-proto": "https" } }, incoming => {
      response.writeHead(incoming.statusCode ?? 502, incoming.headers);
      incoming.on("aborted", () => response.destroy());
      incoming.on("error", () => response.destroy());
      incoming.on("close", () => { if (!incoming.complete) response.destroy(); });
      incoming.pipe(response);
    });
    upstream.on("error", () => { if (!response.headersSent) response.writeHead(502); response.end(); });
    request.on("aborted", () => upstream.destroy());
    response.on("close", () => upstream.destroy());
    request.pipe(upstream);
  });
  await new Promise((resolve, reject) => { proxy.once("error", reject); proxy.listen(0, "127.0.0.1", resolve); });
  const origin = `https://127.0.0.1:${proxy.address().port}`;
  if (!performanceRun && !focused) {
    fixture = await importFixture({ importPerformance, tls, temporary, coreDatabase, daemon, binary, ready, env, host, git: serverEnvironment.OPENGIT_GIT_HTTP_LISTEN, secrets });
    logs.push(["worker.log", fixture.worker]);
    await fixture.ready();
  }
  const webEnv = {
    ...fixture?.config,
    ...env, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", OPENGIT_WEB_DATA_SOURCE: "remote",
    OPENGIT_HANDBOOK_DIR: path.join(root, "target", "mdbook"),
    OPENGIT_GRPC_TARGET: host, OPENGIT_GRPC_TLS: "true", OPENGIT_GRPC_SERVER_NAME: "localhost",
    OPENGIT_GRPC_CA_FILE: path.join(tls, "ca.crt"), NODE_EXTRA_CA_CERTS: path.join(tls, "ca.crt"), OPENGIT_PROTO_FILE: path.join(root, "proto", "opengit.proto"),
    OPENGIT_PLATFORM_TASK_TOKEN: (await readFile(platformTokenFile, "utf8")).trim(),
    WEB_SESSION_KEY: key, WEB_SESSION_DB: path.join(temporary, "session.sqlite"), WEB_ORIGIN: origin,
    OPENGIT_WEB_API_ORIGIN: `http://127.0.0.1:${backendPort}`,
    OPENGIT_GIT_HTTP_ORIGIN: `https://${serverEnvironment.OPENGIT_GIT_HTTP_LISTEN}`,
    OPENGIT_GIT_SSH_ORIGIN: `ssh://${serverEnvironment.OPENGIT_GIT_SSH_LISTEN}`,
    HOSTNAME: "127.0.0.1", PORT: String(backendPort),
  };
  const build = performanceRun && process.env.OPENGIT_PERF_WEB_DIR ? path.resolve(process.env.OPENGIT_PERF_WEB_DIR) : web;
  const standalone = path.join(temporary, "standalone");
  await cp(path.join(build, ".next", "standalone"), standalone, { recursive: true });
  await cp(path.join(build, ".next", "static"), path.join(standalone, ".next", "static"), { recursive: true, force: true });
  await cp(path.join(build, "public"), path.join(standalone, "public"), { recursive: true, force: true });
  report.artifacts = {
    coreSha256: createHash("sha256").update(await readFile(binary("opengit"))).digest("hex"),
    webBuildId: (await readFile(path.join(standalone, ".next", "BUILD_ID"), "utf8")).trim(),
  };
  const nextArguments = [path.join(standalone, "server.js")];
  const startWeb = environment => daemon(process.execPath, nextArguments, environment, path.dirname(nextArguments[0]));
  next = startWeb(webEnv);
  logs.push(["web.log", next]);
  await ready(async () => (await fetch(`http://127.0.0.1:${backendPort}/api/health`)).status === 200, next, "Web BFF");
  const probeResponse = async pathname => {
    const response = await fetch(`http://127.0.0.1:${backendPort}${pathname}`, { signal: AbortSignal.timeout(8_000) });
    return { status: response.status, body: await response.json() };
  };
  const liveProbe = await probeResponse("/api/live");
  const readyProbe = await probeResponse("/api/ready");
  if (liveProbe.status !== 200 || liveProbe.body.data?.live !== true || readyProbe.status !== 200 || readyProbe.body.data?.ready !== true) {
    throw new Error("The disposable Web live/ready probes did not become healthy.");
  }
  let webRestarts = 0;
  const restartWeb = async whileStopped => {
    await stopDaemon(next);
    await whileStopped?.();
    next = startWeb(webEnv);
    logs.push([`web-restart-${++webRestarts}.log`, next]);
    await ready(async () => (await probeResponse("/api/ready")).status === 200, next, "Restarted Web BFF");
  };
  let upstreamRestarts = 0;
  const restartCore = async () => {
    await stopDaemon(server);
    server = daemon(binary("opengit"), [], serverEnvironment);
    logs.push([`opengit-restart-${++upstreamRestarts}.log`, server]);
    await ready(async () => (await probeResponse("/api/ready")).status === 200, server, "Restarted OpenGit with ready gRPC channel");
  };
  const runSlowConsumer = async () => {
    const repository = "alice/web-slow-consumer";
    await og(["repo", "create", "web-slow-consumer", "--description", "Disposable paused SSE transport acceptance"]);
    await og(["issue", "create", "-R", repository, "--title", "Slow SSE consumer", "--body", "Real bounded transport fault."]);
    report.slowConsumer = await slowConsumerAcceptance({
      target: host, caFile: path.join(tls, "ca.crt"), protoFile: path.join(root, "proto", "opengit.proto"),
      token: (await readFile(tokenFile, "utf8")).trim(), repository, webOrigin: `http://127.0.0.1:${backendPort}`, publicOrigin: origin,
      onProgress: progress => console.log(`Slow-consumer progress ${JSON.stringify(progress)}`),
    });
  };
  if (importPerformance) {
    report.scope = "import-performance";
    report.importPerformance = { requestsPerMinute: 0, seededSessions: manySessions ? 10_000 : 0, runs: [] };
    await fixture.performance({
      origin, alice: (await readFile(tokenFile, "utf8")).trim(), reader: (await readFile(tokenFiles.reader, "utf8")).trim(),
      report: report.importPerformance,
    });
    report.status = "passed";
  } else if (performanceRun) {
    report.probes = { live: true, ready: true };
    const { measurePerformance } = await import("./integration-performance.mjs");
    const connection = {
      target: host, caFile: path.join(tls, "ca.crt"), protoFile: path.join(root, "proto", "opengit.proto"),
      token: (await readFile(tokenFile, "utf8")).trim(), repository: report.repository,
    };
    upstreamStreams = integrationStreams(connection);
    report[streamSoak ? "sseSoak" : "performance"] = await measurePerformance({
      origin, repository: connection.repository, token: connection.token,
      waitForRelease: upstreamStreams.release, restartWeb, restartCore, soak: streamSoak,
    });
    if (process.argv.includes("--slow-consumer")) await runSlowConsumer();
    report.status = "passed";
  } else if (!focused) {
    await checkCustomCredentialDialog(origin, (await readFile(tokenFile, "utf8")).trim());
    report.customCredentialDialog = true;
    await stopDaemon(next);
    next = startWeb({ ...webEnv, OPENGIT_COMPATIBLE_VERSION: "incompatible-acceptance-version" });
    logs.push(["web-incompatible-version.log", next]);
    await ready(async () => (await probeResponse("/api/live")).status === 200, next, "Web BFF compatibility failure check");
    const incompatibleProbe = await probeResponse("/api/ready");
    if (incompatibleProbe.status !== 503 || incompatibleProbe.body.error?.message !== "Web readiness is unavailable.") {
      throw new Error("The disposable Web readiness probe accepted an incompatible OpenGit version.");
    }
    await stopDaemon(next);
    next = startWeb(webEnv);
    logs.push(["web-compatible-version.log", next]);
    await ready(async () => (await probeResponse("/api/ready")).status === 200, next, "Web BFF readiness after compatibility recovery");
    report.probes = { live: true, ready: true, incompatibleVersionRejected: true, compatibilityRecovery: true };
    console.log("Checking private repository import, unattended queue recovery, expired sessions, LFS and history resume.");
    report.imports = await fixture.test({ origin, restartWeb, alice: (await readFile(tokenFile, "utf8")).trim(), reader: (await readFile(tokenFiles.reader, "utf8")).trim() });
    console.log("Import integration passed", report.imports);
    if (process.argv.includes("--imports-only")) report.status = "passed";
  }
  if (!performanceRun && !importPerformance && !process.argv.includes("--imports-only")) {
  if (process.argv.includes("--slow-consumer")) {
    await runSlowConsumer();
    // 慢读仓库只用于故障证据。删除它的全局事件后再跑审计分页，避免验收数据互相污染。
    await stopDaemon(server);
    const database = coreDatabase.open();
    try {
      database.prepare("DELETE FROM events WHERE repo=(SELECT id FROM repos WHERE owner=? AND name=?)").run("alice", "web-slow-consumer");
    } finally { database.close(); }
    delete serverEnvironment.OPENGIT_RATE_PER_MINUTE;
    server = daemon(binary("opengit"), [], serverEnvironment);
    logs.push(["opengit-after-slow-consumer.log", server]);
    await ready(async () => /^opengit 127\.0\.0\.1:\d+/m.test(server.output()), server, "OpenGit after slow-consumer fault");
  }
  upstreamStreams = integrationStreams({ target: host, caFile: path.join(tls, "ca.crt"), protoFile: path.join(root, "proto", "opengit.proto"), token: (await readFile(tokenFile, "utf8")).trim(), repository: report.repository });
  control = await integrationControl({
    og, userEnvironments, repository: report.repository, secondRepository, sessionDatabase: webEnv.WEB_SESSION_DB, upstreamStreams,
    restartWeb,
    restartOpenGit: restartCore,
    stopOpenGit: async () => { await stopDaemon(server); server = undefined; },
    rotateOpenGitEpoch: async () => {
      await stopDaemon(server);
      const database = coreDatabase.open();
      try {
        const changed = database.prepare("UPDATE settings SET value=? WHERE key='epoch'").run(randomBytes(16).toString("hex"));
        if (changed.changes !== 1) throw new Error("The disposable OpenGit epoch setting was not updated.");
      } finally { database.close(); }
      server = daemon(binary("opengit"), [], serverEnvironment);
      logs.push([`opengit-epoch-rotate-${++upstreamRestarts}.log`, server]);
      await ready(async () => (await probeResponse("/api/ready")).status === 200, server, "Restarted OpenGit after epoch rotation with ready gRPC channel");
    },
    advanceEventSequence: async () => {
      await stopDaemon(server);
      const database = coreDatabase.open();
      const sequence = "9223372036854775700";
      try {
        const changed = postgres ? { changes: Number(database.get("SELECT setval(pg_get_serial_sequence('events','id'), ?, true)", sequence) === sequence) }
          : database.prepare("UPDATE sqlite_sequence SET seq=CAST(? AS INTEGER) WHERE name='events'").run(sequence);
        if (changed.changes !== 1) throw new Error("The disposable event sequence was not updated.");
      } finally { database.close(); }
      server = daemon(binary("opengit"), [], serverEnvironment);
      logs.push([`opengit-event-sequence-${++upstreamRestarts}.log`, server]);
      await ready(async () => (await probeResponse("/api/ready")).status === 200, server, "Restarted OpenGit after event sequence advance with ready gRPC channel");
      return { sequence };
    },
    expireAction: (account, kind) => {
      const db = coreDatabase.open();
      try {
        const row = kind === "challenge"
          ? db.prepare("UPDATE two_factor_challenges SET expires_at=0 WHERE login=? AND used_at=0 AND expires_at>0").run(account)
          : db.prepare("UPDATE account_email_actions SET expires_at=0 WHERE login=? AND kind=? AND consumed_at=0").run(account, kind);
        if (row.changes !== 1) throw new Error("Expected exactly one disposable action.");
      } finally { db.close(); }
    },
    setPreferencesAvailable: async available => {
      // 仅重命名本 runner 自有临时表，保留真实账号数据并在 finally 中恢复。
      const database = coreDatabase.open();
      try {
        const present = postgres ? database.get("SELECT to_regclass('user_preferences')") : database.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='user_preferences'").get();
        if (available && !present) database.exec("ALTER TABLE acceptance_unavailable_preferences RENAME TO user_preferences");
        if (!available && present) database.exec("ALTER TABLE user_preferences RENAME TO acceptance_unavailable_preferences");
      } finally { database.close(); }
      return { available };
    },
    setSeedAdmin: async admin => {
      // 仅修改 runner 自建临时库，保留现有 Web 会话以检查管理员撤权。
      await stopDaemon(server);
      const database = coreDatabase.open();
      try {
        const changed = database.prepare("UPDATE principals SET admin=? WHERE name='opengit' AND kind='user'").run(postgres ? admin : admin ? 1 : 0);
        if (changed.changes !== 1) throw new Error("The disposable seed administrator was not updated.");
      } finally { database.close(); }
      server = daemon(binary("opengit"), [], serverEnvironment);
      logs.push([`opengit-seed-admin-${++upstreamRestarts}.log`, server]);
      await ready(async () => (await probeResponse("/api/ready")).status === 200, server, "Restarted OpenGit after seed administrator change with ready gRPC channel");
      return { admin };
    },
    disconnectStreams: () => { const count = proxyStreams.size; for (const response of proxyStreams) response.destroy(); return count; },
  });
  secrets.add(control.url);
  const sshDirectory = path.join(temporary, "ssh");
  await mkdir(sshDirectory, { mode: 0o700 });
  await command("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "web-acceptance", "-f", "client"], { cwd: sshDirectory });
  secrets.add((await readFile(path.join(sshDirectory, "client.pub"), "utf8")).split(" ")[1]);
  console.log("Running live API and browser acceptance against the disposable repository.");
  const suiteArgs = focused ? ["run", "test", "--",
    ...(projectsOnly ? ["tests/projects-live.spec.ts", "tests/integration.spec.ts", "--grep", "projects-live.spec.ts|continues project queries"]
      : i18nOnly ? [...Object.keys(i18nSuites).map(file => "tests/" + file), "--grep", "@i18n"]
      : deploymentOnly ? ["tests/admin-live.spec.ts", "--grep", "deployment settings"] : ["tests/security-live.spec.ts"]),
    "--project=desktop", "--workers=1"] : ["run", "test:integration", "--"];
  const result = await command("npm", [...suiteArgs, "--reporter=list,json", "--output", path.join(temporary, "test-results")], {
    cwd: web, timeout: 600_000, allowFailure: true, log: "playwright.log",
    env: {
      ...webEnv, NODE_EXTRA_CA_CERTS: path.join(tls, "ca.crt"), OPENGIT_TEST_URL: origin,
      OPENGIT_TEST_TOKEN_FILE: tokenFile, OPENGIT_TEST_REPO: report.repository,
      OPENGIT_TEST_SSH_ADDRESS: serverEnvironment.OPENGIT_GIT_SSH_LISTEN, OPENGIT_TEST_SSH_DIRECTORY: sshDirectory,
      OPENGIT_TEST_SSH_REPORT: reportDirectory, OPENGIT_TEST_RESOURCE_DIR: resourceDirectory,
      OPENGIT_TEST_WEBHOOK_REPORT: reportDirectory, OPENGIT_TEST_WEBHOOK_ORIGIN: webhookOrigin, OPENGIT_TEST_WEBHOOK_SECRET: webhookSecret,
      OPENGIT_TEST_READER_TOKEN_FILE: tokenFiles.reader, OPENGIT_TEST_WRITER_TOKEN_FILE: tokenFiles.writer,
      OPENGIT_TEST_OUTSIDER_TOKEN_FILE: tokenFiles.outsider, OPENGIT_TEST_SECOND_REPO: secondRepository,
      OPENGIT_TEST_AUTH: "1", OPENGIT_TEST_REQUIRE_EXTENDED: "1", OPENGIT_TEST_CONTROL_URL: control.url,
      OPENGIT_TEST_ALLOW_WRITES: "1", OPENGIT_TEST_REQUIRE_LIVE: "1", OPENGIT_TEST_HTTPS: "true",
      OPENGIT_TEST_ALTERNATE_REF: "feature/web-p0",
      PLAYWRIGHT_JSON_OUTPUT_FILE: path.join(temporary, "playwright.json"),
    },
  });
  console.log(redact(result.output));
  if (probes.size) throw new Error("Unremoved object storage probe.");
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
  const count = suite => (suite.specs?.length ?? 0) + (suite.suites ?? []).reduce((sum, child) => sum + count(child), 0);
  report.expectedTests = count(results);
  report.suites = results.suites.map(suite => ({ file: path.basename(suite.file), tests: count(suite) }));
  const minimumBySuite = projectsOnly ? { "projects-live.spec.ts": 3, "integration.spec.ts": 1 } : i18nOnly ? i18nSuites : deploymentOnly ? { "admin-live.spec.ts": 1 } : {
    "security-live.spec.ts": 4, "knowledge-live.spec.ts": 3,
    "interaction-live.spec.ts": 14, "repositories-live.spec.ts": 15, "issues-live.spec.ts": 14, "mr-live.spec.ts": 16, "access-live.spec.ts": 13, "releases-live.spec.ts": 6,
    "auth-live.spec.ts": 7, "admin-live.spec.ts": 17, "mail-live.spec.ts": 1, "integration.spec.ts": 11, "projects-live.spec.ts": 3,
    "permissions-live.spec.ts": 7, "notifications-live.spec.ts": 7, "sse-recovery-live.spec.ts": 20,
    "preferences-live.spec.ts": 7, "ssh-keys-live.spec.ts": 3,
  };
  const expectedSuites = securityOnly ? ["security-live.spec.ts"] : Object.keys(minimumBySuite).sort();
  const actualSuites = report.suites.map(suite => suite.file).sort();
  const allSuitesPresent = JSON.stringify(actualSuites) === JSON.stringify(expectedSuites)
    && report.suites.every(suite => suite.tests >= minimumBySuite[suite.file]);
  if (result.code !== 0 || results.stats?.skipped > 0 || results.stats?.unexpected > 0 || results.stats?.flaky > 0 || results.stats?.expected !== report.expectedTests || !allSuitesPresent || report.expectedTests < expectedSuites.reduce((sum, file) => sum + minimumBySuite[file], 0)) throw new Error("Every discovered live integration test must pass with zero skipped, unexpected or flaky tests.");
  report.status = "passed";
  }
} catch (error) {
  report.status = "failed";
  report.error = redact(error instanceof Error ? error.message : String(error));
  console.error(report.error);
  process.exitCode = 1;
} finally {
  try {
    if (receiver) { receiver.closeAllConnections(); await new Promise(resolve => receiver.close(resolve)); }
    try { await fixture?.close(); } catch (error) { cleanupFailure(error); }
    try { await control?.close(); } catch (error) { cleanupFailure(error); }
    // 先停止 Web BFF，避免浏览器测试留下的 SSE 自动重连重新占满隔离 OpenGit 流名额。
    try { await stopDaemon(next); next = undefined; } catch (error) { cleanupFailure(error); }
    try { await upstreamStreams?.close(); } catch (error) { cleanupFailure(error); }
    if (process.argv.includes("--slow-consumer") && server) {
      // 慢读故障会刻意触发资源耗尽。清理前重启一次隔离进程，确保所有传输信号量和来源限流计数归零。
      try {
        serverEnvironment.OPENGIT_RATE_PER_MINUTE = "0";
        await stopDaemon(server);
        server = daemon(binary("opengit"), [], serverEnvironment);
        logs.push(["opengit-cleanup-final.log", server]);
        await ready(async () => /^opengit 127\.0\.0\.1:\d+/m.test(server.output()), server, "OpenGit final cleanup instance");
      } catch (error) { cleanupFailure(error); }
    }
    if (server && ownerEnv) {
      const stats = await command(binary("og"), ["admin", "stats", "--json"], { env: ownerEnv, cleanup: true, allowFailure: true });
      console.error(`Cleanup upstream stats: ${redact(stats.output).trim()}`);
    }
    report.tokensRevoked = 0;
    const pendingRevocations = [];
    for (const minted of mintedTokens) {
      try { await og(["auth", "token", "revoke", minted.id, "--yes"], { env: minted.env, cleanup: true }); report.tokensRevoked++; }
      catch (error) { pendingRevocations.push({ minted, error }); }
    }
    // 慢读故障可能让旧 RPC 的 SQLite 写者在进程重启后仍处于释放窗口。先做有界重试，
    // 再对本 runner 自有的临时数据库执行一次停服清理，避免把已完成的故障验收误报为失败。
    for (let attempt = 1; pendingRevocations.length && attempt <= 3; attempt++) {
      await delay(attempt * 500);
      for (let index = pendingRevocations.length - 1; index >= 0; index--) {
        const { minted } = pendingRevocations[index];
        try { await og(["auth", "token", "revoke", minted.id, "--yes"], { env: minted.env, cleanup: true }); report.tokensRevoked++; pendingRevocations.splice(index, 1); }
        catch { /* 继续重试或进入临时库清理。 */ }
      }
    }
    if (pendingRevocations.length) {
      try {
        await stopDaemon(server);
        server = undefined;
        const database = coreDatabase.open();
        try {
          const ids = pendingRevocations.map(({ minted }) => minted.id);
          database.prepare(`DELETE FROM tokens WHERE id IN (${ids.map(() => "?").join(",")})`).run(...ids);
          const remaining = pendingRevocations.filter(({ minted }) => database.prepare("SELECT 1 FROM tokens WHERE id=?").get(minted.id));
          if (remaining.length) throw new Error("Temporary token cleanup left active credentials.");
        } finally { database.close(); }
        report.tokensRevoked += pendingRevocations.length;
        report.cleanupTokenFallback = "temporary database cleanup after bounded CLI retries";
      } catch (error) { cleanupFailure(error); }
    }
    report.tokenRevoked = report.tokensRevoked === mintedTokens.length;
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
    try { coreDatabase?.close(); } catch (error) { cleanupFailure(error); }
    try { await rm(temporary, { recursive: true, force: true }); report.cleanup = true; }
    catch (error) { cleanupFailure(error); }
    report.finishedAt = new Date().toISOString();
    await writeFile(path.join(reportDirectory, "summary.json"), JSON.stringify(report, null, 2) + "\n");
    console.log(`Sanitized acceptance report saved to ${reportDirectory}`);
  }
}
