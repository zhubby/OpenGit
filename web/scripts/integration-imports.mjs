/**
 * [INPUT]: 一次性 TLS、临时 SQLite 或 PostgreSQL 平台任务库、临时账号、本地 Git、导入进程和生产 Web。
 * [OUTPUT]: 可选大仓并发压力样本、四类凭证、列仓拒绝与限流、失败后重试、Git HEAD 检测、浏览器快照确认、顶栏进度、收件箱终态与已读隔离、取消和超时、跨账号恢复、旧任务和过期会话隔离、真实 Git、LFS、预检重试增量抓取和 GitLab 历史短页续读与恢复断言，不回显凭证。
 * [POS]: 回环 HTTP 与 HTTPS 来源和协议不一致的克隆地址，模拟自建 GitLab 和 GHES，不访问第三方私有项目。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { chromium } from "@playwright/test";

export async function checkCustomCredentialDialog(origin, token) {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ baseURL: origin, ignoreHTTPSErrors: true, locale: "zh-CN",
      viewport: { width: 390, height: 844 }, hasTouch: true });
    const { request } = context;
    const csrf = (await (await request.get("/api/auth/csrf")).json()).data.token;
    const login = await request.post("/api/auth/session", { headers: { origin, "x-csrf-token": csrf }, data: { token } });
    assert.equal(login.status(), 200);
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    await page.goto("/account/credentials");
    const dialog = () => page.getByRole("dialog");
    const add = page.getByRole("button", { name: "添加凭证", exact: true });
    const entries = [
      ["自建 GitLab", "https://gitlab-one.example.invalid", "custom-gitlab-one"],
      ["自建 GitLab", "http://gitlab-two.example.invalid", "custom-gitlab-two"],
      ["GitHub Enterprise Server (GHES)", "https://ghes.example.invalid", "custom-ghes"],
    ];
    for (const [platform, address, label] of entries) {
      await add.tap();
      await dialog().locator("input[name=label]").fill(label);
      const picker = dialog().getByRole("combobox", { name: "托管平台", exact: true });
      await picker.tap();
      await page.getByRole("option", { name: platform, exact: true }).tap();
      await dialog().locator("input[name=instance]").fill(address);
      await dialog().locator("input[name=token]").fill(randomUUID());
      await dialog().getByRole("button", { name: "添加凭证", exact: true }).tap();
      const row = page.getByRole("listitem").filter({ hasText: label });
      await row.waitFor();
      assert((await row.innerText()).includes(address));
    }
    assert.equal(await page.getByRole("listitem").filter({ hasText: "custom-gitlab" }).count(), 2);
    for (const [, , label] of entries.reverse()) {
      const row = page.getByRole("listitem").filter({ hasText: label });
      await row.getByRole("button", { name: "删除", exact: true }).tap();
      await row.getByText("确认删除此凭证？").waitFor();
      await row.getByRole("button", { name: "删除", exact: true }).tap();
      await row.waitFor({ state: "detached" });
    }
  } finally { await browser.close(); }
}

export async function importFixture({ importPerformance, tls, temporary, coreDatabase, daemon, binary, ready, env, host, git, secrets }) {
  const token = randomBytes(32).toString("hex");
  const httpToken = randomBytes(32).toString("hex");
  const ghesToken = randomBytes(32).toString("hex");
  secrets.add(token);
  secrets.add(httpToken);
  secrets.add(ghesToken);
  const dir = path.join(temporary, "project");
  await mkdir(dir);
  const isolated = { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
  const run = (...args) => execFileSync("git", ["-c","user.name=author","-c","user.email=author@example.org",...args], { cwd: dir, env: isolated });
  run("init","--quiet","--template=","-b","trunk");
  const bytes = randomBytes(512);
  const oid = createHash("sha256").update(bytes).digest("hex");
  await writeFile(path.join(dir, "asset"), "version https://git-lfs.github.com/spec/v1\noid sha256:" + oid + "\nsize 512\n");
  run("add","asset");
  run("commit","-qm","historical pointer");
  run("rm","asset");
  run("commit","-qm","remove asset");
  run("tag","-a","v1","-m","test");
  run("branch","topic");
  run("notes","add","-m","note");
  const source = path.join(temporary, "repo.git");
  if (importPerformance) {
    const { createLargeRepository } = await import("./integration-import-performance.mjs");
    await createLargeRepository(source, isolated);
  } else run("clone","-q","--mirror",".",source);
  const seen = [];
  const previewGate = { paused: false, reached: false, failBatch: false, packs: 0 };
  let rejected = false;
  const listingFailures = [403, 429, 503];
  const tlsConfig = { key: await readFile(path.join(tls,"tls.key")), cert: await readFile(path.join(tls,"tls.crt")) };
  async function handle(req, res) {
    const plain = !req.socket.encrypted;
    const instance = plain ? httpBase : base;
    const gitlabToken = plain ? httpToken : token;
    const root = plain ? "/gitlab" : "";
    const url = new URL(req.url, instance);
    const json = data => { res.setHeader("Content-Type","application/json"); res.end(JSON.stringify(data)); };
    const fail = status => { res.writeHead(status); res.end(); };
    if (plain && !url.pathname.startsWith(root + "/")) return fail(404);
    const projects = root + "/api/v4/projects";
    const api = projects + "/";
    const enterprise = url.pathname.startsWith("/ghes/");
    const repo = enterprise ? "/ghes/example/demo.git" : root + "/group/sub/repo.git";
    const ghesApi = "/ghes/api/v3/repos/example/demo";
    try {
      if (url.pathname.startsWith(ghesApi)) {
        if (req.method !== "GET" || req.headers.authorization !== "token " + ghesToken) return fail(403);
        const route = url.pathname.slice(ghesApi.length);
        seen.push("ghes-api" + route);
        if (!route) return json({ id: 53, full_name: "example/demo" });
        if (url.searchParams.get("per_page") !== "10") return fail(400);
        if (route === "/labels") return json([{ id: 1, name: "enterprise", color: "123456" }]);
        if (["/milestones", "/issues", "/pulls", "/issues/comments"].includes(route)) return json([]);
        return fail(404);
      }
      if (url.pathname === projects || url.pathname.startsWith(api)) {
        if (req.method !== "GET" || req.headers["private-token"] !== gitlabToken) return fail(403);
        const route = url.pathname === projects ? "" : url.pathname.slice(api.length);
        seen.push(plain ? "http-api/" + route : route);
        if (!route) {
          if (url.searchParams.get("pagination") !== "offset") return fail(400);
          if (!plain && url.searchParams.get("page") === "2") {
            return json([{ id: 43, path_with_namespace: "69520/sigmaos", default_branch: "main",
              http_url_to_repo: "http://proxy.invalid/69520/sigmaos.git" },
            { id: 44, path_with_namespace: "group/../other/repo", default_branch: "main" }]);
          }
          if (url.searchParams.get("page") !== "1") return fail(400);
          if (!plain && listingFailures.length) {
            const status = listingFailures.shift();
            if (status === 429) res.setHeader("Retry-After", "30");
            return fail(status);
          }
          if (!plain) res.setHeader("link", '<https://unrelated.invalid/api/v4/projects?page=2>; rel="next"');
          return json([{ id: 42, path: "repo", path_with_namespace: "group/sub/repo", http_url_to_repo: url.origin.replace(/^https:/, "http:") + repo,
            default_branch: plain ? "trunk" : null, description: "Imported fixture", visibility: "private" }]);
        }
        if (route.toLowerCase() === "group%2fsub%2frepo") return json({ id: 42, path_with_namespace: "group/sub/repo" });
        if (url.searchParams.get("per_page") !== "10") return fail(400);
        const row = { project_id: 42, created_at: "2025-02-01T00:00:00Z", author: { id: 9, username: "carol" }, iid: 7, state: "opened" };
        if (route === "42/labels") {
          const first = url.searchParams.get("page") === "1";
          if (first) {
            res.setHeader("link", "<" + instance + "/api/v4/projects/42/labels?per_page=10&page=2>; rel=\"next\"");
            if (plain) res.setHeader("x-next-page","2");
          }
          return json([{ id: first ? 1 : 2, name: first ? "bug" : "patch", color: "#cccccc" }]);
        }
        if (route === "42/milestones") return json([{ id: 3, title: "launch", state: "active" }]);
        if (route === "42/issues") return json([{ ...row, id: 4, title: "Public issue", confidential: false, labels: ["patch"] },
          { ...row, id: 5, iid: 8, confidential: true, title: "Excluded issue" }]);
        if (route === "42/merge_requests") {
          if (!plain && !rejected) { rejected = true; return fail(503); }
          return json([{ ...row, id: 6, title: "Historical change", source_branch: "gone", target_branch: "trunk" }]);
        }
        if (["42/issues/7/notes","42/merge_requests/7/notes"].includes(route)) {
          const note = { ...row, id: 12, noteable_iid: 7, system: false, internal: false };
          return json([{...note, body: route.includes("issues") ? "issue note" : "merge note"},
            {...note, id: 13, internal: true, body: "Excluded note"}]);
        }
        return fail(404);
      }
      if (!url.pathname.startsWith(repo + "/") || req.headers.authorization !== "Basic " + Buffer.from(enterprise ? "x-access-token:" + ghesToken : "oauth2:" + gitlabToken).toString("base64")) return fail(401);
      const suffix = url.pathname.slice(repo.length);
      seen.push((enterprise ? "ghes" : plain ? "http" : "") + suffix);
      if (previewGate.paused && suffix === "/info/refs") {
        previewGate.reached = true;
        while (previewGate.paused && !res.destroyed) await delay(50);
        if (res.destroyed) return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const input = Buffer.concat(chunks);
      const prefix = "/info/lfs/objects/";
      if (suffix === prefix + "batch" && req.method === "POST" && JSON.parse(input).operation === "download") {
        if (plain && previewGate.failBatch) return fail(503);
        return json({ objects: [{ oid, size: bytes.length, actions: { download: { href: url.origin + repo + prefix + oid } } }] });
      }
      if (suffix === prefix + oid && req.method === "GET") return res.end(bytes);
      if (!(suffix === "/info/refs" && url.search === "?service=git-upload-pack" || suffix === "/git-upload-pack")) return fail(403);
      const backend = promisify(execFile)("git", ["http-backend"], {
        encoding: "buffer", maxBuffer: 64 * 1024 * 1024, timeout: 120_000, env: { ...isolated,
        GIT_PROJECT_ROOT: temporary, PATH_INFO: "/repo.git" + suffix, GIT_HTTP_EXPORT_ALL: "1",
        QUERY_STRING: url.search.slice(1), REQUEST_METHOD: req.method, CONTENT_TYPE: req.headers["content-type"] || "",
        HTTP_CONTENT_ENCODING: req.headers["content-encoding"] || "",
        HTTP_GIT_PROTOCOL: req.headers["git-protocol"] || "", CONTENT_LENGTH: String(input.length) } });
      backend.child.stdin.end(input);
      const { stdout: output } = await backend;
      const start = output.indexOf("\r\n\r\n");
      if (start < 0) return fail(502);
      for (const header of output.subarray(0,start).toString().split("\r\n")) {
        const split = header.indexOf(":");
        res.setHeader(header.slice(0,split), header.slice(split + 1).trim());
      }
      if (plain && suffix === "/git-upload-pack" && output.subarray(start + 4).includes("PACK")) previewGate.packs++;
      res.end(output.subarray(start + 4));
    } catch { fail(500); }
  }
  const upstream = https.createServer(tlsConfig, handle);
  const httpUpstream = http.createServer(handle);
  const servers = [upstream, httpUpstream];
  const socketDir = await mkdtemp("/tmp/og-import-");
  for (const server of servers) {
    await new Promise((resolve,reject) => { server.once("error", reject); server.listen(0,"127.0.0.1",resolve); });
  }
  const base = "https://127.0.0.1:" + upstream.address().port;
  const httpBase = "http://127.0.0.1:" + httpUpstream.address().port + "/gitlab";
  const ghes = new URL("/ghes", base).href;
  const config = { WEB_IMPORT_SOCKET: path.join(socketDir,"worker.sock"),
    WEB_IMPORT_GITLAB_CA: path.join(tls,"ca.crt"), WEB_IMPORT_GHES_CA: path.join(tls,"ca.crt") };
  const worker = daemon(binary("opengit-import"), [], { PATH: env.PATH, ...config, OPENGIT_GRPC_TARGET: host, OPENGIT_GRPC_CA_FILE: config.WEB_IMPORT_GITLAB_CA,
    WEB_IMPORT_LFS_ORIGIN: "https://" + git, WEB_IMPORT_DIR: path.join(temporary,"worker") });
  return {
    worker, config, ready: () => ready(async () => (await stat(config.WEB_IMPORT_SOCKET)).isSocket(), worker,"Import worker"),
    performance: async args => {
      const { measureImportPerformance } = await import("./integration-import-performance.mjs");
      await measureImportPerformance({ ...args, base, token, source, env: isolated, temporary, coreDatabase, tls });
    },
    test: async args => {
      try { return await test({ ...args, token, base, httpBase, httpToken, ghes, ghesToken, seen, oid, temporary, coreDatabase, previewGate }); }
      catch (e) { console.error("Import fixture requests", seen); throw e; }
    },
    async close() {
      for (const server of servers) {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
      }
      await rm(socketDir,{ recursive: true, force: true });
    },
  };
}

async function test({ origin, token, base, httpBase, httpToken, ghes, ghesToken, seen, oid, temporary, coreDatabase, alice, reader, restartWeb, previewGate }) {
  const browser = await chromium.launch();
  try {
    const sensitive = [token, httpToken, ghesToken, alice, reader];
    const login = async personal => {
      const context = await browser.newContext({ baseURL: origin, ignoreHTTPSErrors: true, locale: "en-US", hasTouch: true, viewport: { width: 320, height: 800 } });
      const request = context.request;
      async function api(url, data, status = 200, method = "POST", key = randomUUID()) {
        const headers = data ? { origin, "x-csrf-token": (await (await request.get("/api/auth/csrf")).json()).data.token } : {};
        if (data && url.startsWith("/api/imports")) headers["idempotency-key"] = key;
        const response = await request.fetch(url, { method: data ? method : "GET", headers, data });
        assert.equal(response.status(), status, url + " HTTP " + response.status());
        const body = await response.text();
        assert(!sensitive.some(value => body.includes(value)), "Private credential returned");
        assert(!body.includes('"taskSession"'), "Private task session returned");
        assert(!body.includes('"platformId"'), "Internal platform id returned");
        if (status === 204) return;
        const payload = await response.json();
        return response.ok() ? payload.data : payload.error;
      }
      await api("/api/auth/session", { token: personal });
      const session = (await context.cookies()).find(cookie => cookie.name === "__Host-opengit_session");
      assert(session, "Missing disposable session");
      sensitive.push(session.value);
      return { api, context, sessionHash: createHash("sha256").update(session.value).digest("hex") };
    };
    const { api, context } = await login(alice);
    const { api: other, context: otherContext } = await login(reader);
    const credentials = "/api/account/credentials";
    const imports = "/api/imports";
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    await page.goto("/account/credentials");
    const combo = name => page.getByRole("combobox", { name, exact: true });
    const option = name => page.getByRole("option", { name, exact: true });
    const providers = ["GitHub.com", "GitLab.com", "Self-managed GitLab", "GitHub Enterprise Server (GHES)"];
    const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    const dialog = () => page.getByRole("dialog");
    async function chooseProvider(name) {
      const picker = dialog().getByRole("combobox", { name: "Hosting platform", exact: true });
      await picker.click();
      await page.getByRole("option", { name, exact: true }).click();
    }
    async function add(providerName, label, value, address = "") {
      await page.getByRole("button", { name: "Add credential", exact: true }).click();
      await dialog().locator("input[name=label]").fill(label);
      await chooseProvider(providerName);
      if (address) await dialog().locator("input[name=instance]").fill(address);
      await dialog().locator("input[name=token]").fill(value);
      await dialog().getByRole("button", { name: "Add credential", exact: true }).click();
      await page.getByText(label, { exact: true }).waitFor();
    }
    assert.equal(await page.locator("select").count(), 0);
    await add(providers[0], "github-cloud", randomUUID());
    await add(providers[1], "gitlab-cloud", randomUUID());
    await add(providers[2], "read-only", token, base);
    const { id, version } = (await api(credentials)).credentials.find(c => c.label === "read-only");
    assert.equal((await other(credentials)).credentials.length,0);
    await other(credentials, { id, version, remove: true },404,"PATCH");
    await add(providers[3], "enterprise", ghesToken, ghes);
    let writes = 0;
    const countWrites = request => {
      if (request.method() === "POST" && request.url().endsWith(credentials)) writes++;
    };
    page.on("request", countWrites);
    await page.getByRole("button", { name: "Add credential", exact: true }).click();
    const label = dialog().locator("input[name=label]");
    const instance = dialog().locator("input[name=instance]");
    const secret = dialog().locator("input[name=token]");
    const submit = dialog().getByRole("button", { name: "Add credential", exact: true });
    assert(await label.evaluate(node => document.activeElement === node), "Credential name should receive initial focus");
    await label.fill("http-gitlab");
    await chooseProvider(providers[3]);
    await instance.fill(httpBase);
    await secret.fill(randomUUID());
    await submit.click();
    await dialog().locator("input[name=instance][aria-invalid=true]").waitFor();
    await chooseProvider(providers[2]);
    assert.equal(await label.inputValue(), "http-gitlab");
    assert.equal(await instance.inputValue(), "");
    assert(!(await secret.inputValue()), "Switching provider kept the previous token");
    const fields = await dialog().locator("form input:not([type=hidden]), form [role=combobox]")
      .evaluateAll(nodes => nodes.map(node => node.name || node.getAttribute("role")));
    assert.deepEqual(fields, ["label", "combobox", "instance", "token"]);
    await label.fill("   ");
    await instance.fill("gitlab.invalid");
    await secret.fill("invalid token");
    await submit.click();
    for (const field of ["label", "instance", "token"]) {
      await dialog().locator("input[name=" + field + "][aria-invalid=true]").waitFor();
    }
    await instance.fill(base + "/");
    await label.fill("read-only");
    await secret.fill(randomUUID());
    await submit.click();
    await dialog().locator("input[name=label][aria-invalid=true]").waitFor();
    await label.fill("http-gitlab");
    await instance.fill(httpBase + "/api/v4");
    await secret.fill(httpToken);
    await submit.click();
    await dialog().locator("input[name=instance][aria-invalid=true]").waitFor();
    assert(await secret.inputValue() === httpToken, "Client validation cleared the access token");
    assert.equal(writes, 0, "An invalid credential reached the server");
    await instance.fill(httpBase + "/");
    await dialog().getByRole("status").filter({ hasText: /HTTP/ }).waitFor();
    assert(await noOverflow(), "Credential form exceeds 320px");
    await submit.click();
    await page.getByText("http-gitlab", { exact: true }).waitFor();
    page.off("request", countWrites);
    assert.equal(writes, 1, "Expected the first valid HTTP credential submission to succeed");
    const saved = (await api(credentials)).credentials;
    const enterprise = saved.find(c => c.label === "enterprise");
    const httpCredential = saved.find(c => c.label === "http-gitlab");
    assert.equal(httpCredential.instance, httpBase);
    assert.deepEqual(saved.map(c => c.provider).sort(), ["ghes", "github", "gitlab", "gitlab-self-managed", "gitlab-self-managed"]);
    assert.equal(saved.find(c => c.id === id).version, version);
    assert(await noOverflow(), "Credential list exceeds 320px");
    for (const site of [{ provider: "ghes", instance: base }, { provider: "gitlab-self-managed", instance: ghes },
      { provider: "ghes", instance: httpBase }, { provider: "gitlab", instance: "http://gitlab.com" },
      { provider: "github", instance: "http://github.com" },
      { provider: "gitlab-self-managed", instance: "http://gitlab.com" },
      { provider: "gitlab-self-managed", instance: httpBase + "/api/v4" },
      { provider: "github", instance: "https://gitlab.com" }, { instance: base }]) {
      await api(credentials, { ...site, label: "invalid", token: randomUUID() }, 400);
    }
    const extra = (await api(credentials, { provider: "ghes", instance: ghes + "-other", label: "enterprise-other", token: randomUUID() }, 201)).credentials
      .find(c => c.label === "enterprise-other");
    assert(extra);
    await api(credentials, { id, version: version + 1, provider: "ghes", token: randomUUID() }, 400, "PATCH");
    const source = base + "/group/sub/repo";
    const options = { source, owner: "alice", name: "repo", credentialId: id, history: true };
    await api(imports,{ ...options, token },400);
    assert.equal((await api(imports, { ...options, source: "https://github.com/example/repo" }, 400)).code, "IMPORT_CREDENTIAL_MISMATCH");
    assert.equal((await api(imports, { ...options, branch: "bad branch" }, 400)).code, "IMPORT_BRANCH_INVALID");
    assert.equal((await api(imports, { ...options, name: "bad..name" }, 400)).code, "IMPORT_NAME_INVALID");
    await other(imports,options,400);
    assert.equal((await api(imports)).enabled,true);
    await page.goto("/new/import");
    assert.equal(await page.locator("form select").count(), 0);
    assert.equal(await page.getByText(/^(Recent imports|No imports yet\.)$/).count(), 0);
    const credential = combo("Choose a source credential");
    assert.equal(await credential.textContent(), "Select a saved third-party credential");
    const listing = () => page.waitForResponse(response => response.url().endsWith("/api/imports/repositories?credentialId=" + id) && response.request().method() === "GET");
    const form = page.locator("form").filter({ has: credential });
    const deniedListing = listing();
    await credential.tap();
    await option("read-only · Self-managed GitLab").tap();
    const denied = await deniedListing;
    assert.equal(denied.status(), 502);
    assert.equal((await denied.json()).error.code, "IMPORT_SOURCE_DENIED");
    await form.getByRole("alert").filter({ hasText: "The source denied access" }).waitFor();
    await form.locator('a[href="/account/credentials"]').waitFor();
    const reload = form.getByRole("button", { name: "Try again", exact: true });
    const limitedListing = listing();
    await reload.tap();
    const limited = await limitedListing;
    assert.equal(limited.status(), 429);
    assert.equal(limited.headers()["retry-after"], "30");
    assert.equal((await limited.json()).error.code, "IMPORT_SOURCE_LIMITED");
    await form.getByRole("alert").filter({ hasText: "Too many requests" }).waitFor();
    assert(await reload.isDisabled());
    await page.clock.install();
    await page.clock.fastForward(31_000);
    const failedListing = listing();
    await reload.tap();
    const unavailable = await failedListing;
    assert.equal(unavailable.status(), 503);
    assert.equal((await unavailable.json()).error.code, "IMPORT_SOURCE_UNAVAILABLE");
    await form.getByRole("alert").filter({ hasText: "Cannot load repositories" }).waitFor();
    await form.getByText(unavailable.headers()["x-request-id"], { exact: true }).waitFor();
    assert(await combo("Source repository").isDisabled());
    assert(await noOverflow(), "Repository list error exceeds 320px");
    const repositoriesResponse = listing();
    await reload.tap();
    const projects = (await (await repositoriesResponse).json()).data.repositories;
    await form.getByRole("alert").waitFor({ state: "hidden" });
    assert.equal((await api(imports)).jobs.length, 0, "Reloading repositories must not start a preview");
    assert.equal(projects[0].source, source + ".git", "The HTTPS credential must override GitLab’s HTTP clone URL");
    assert.equal(projects.length, 2, "Expected both pages without the invalid project path");
    assert.equal(projects[1].source, base + "/69520/sigmaos.git");
    assert.equal(projects[1].branch, "main");
    const sourceRepository = combo("Source repository");
    await sourceRepository.tap();
    await option("69520/sigmaos · main").tap();
    assert.equal(await page.locator("input[name=name]").inputValue(), "sigmaos");
    assert.equal(await page.locator("input[name=branch]").inputValue(), "main");
    await sourceRepository.tap();
    await option("group/sub/repo · Detect automatically").tap();
    assert.equal(await page.locator("input[name=branch]").inputValue(), "");
    await form.getByText(/preview will read Git HEAD/).waitFor();
    assert.equal(await credential.textContent(), "read-only · Self-managed GitLab");
    await api(imports, { ...options, source: ghes + "/example/demo" }, 400);
    await api(imports, { ...options, source: base + "-other/group/sub/repo" }, 400);
    await combo("Destination owner").tap();
    await option("alice").tap();
    await page.locator("input[name=history]").check();
    const destination = page.locator("input[name=name]");
    await destination.fill("bad..name");
    await page.locator("form button[type=submit]").click();
    await page.locator("input[name=name][aria-invalid=true]").waitFor();
    await destination.fill("repo");
    const created = page.waitForResponse(r => r.url().endsWith(imports) && r.request().method() === "POST");
    await page.locator("form button[type=submit]").click();
    const job = (await (await created).json()).data.job;
    assert.equal(job.source, source + ".git");
    const url = imports + "/" + job.id;
    await other(url,undefined,404);
    const until = async (state, path = url) => {
      let j;
      for (let n = 0; n < 160; n++) {
        j = (await api(path)).job;
        if (j.state === state) return j;
        if (["done","failed","unknown","conflict","cancelled"].includes(j.state)) break;
        await delay(150);
      }
      throw new Error("Expected " + state + ", got " + JSON.stringify(j));
    };
    const preview = await until("ready");
    assert(!preview.repoId);
    const snap = preview.snapshot;
    assert.deepEqual([snap.branch,snap.branches,snap.tags,snap.notes,snap.lfsCount,snap.lfsBytes],["trunk",2,1,1,1,"512"]);
    const card = task => page.getByRole("article", { name: task.owner + "/" + task.name, exact: true });
    const notices = async (client = api, unread = false) =>
      (await client("/api/notifications?limit=200&unread=" + unread)).imports ?? [];
    const results = async task => (await notices()).filter(item => item.job === task.id);
    const inbox = page.getByRole("region", { name: "Inbox", exact: true });
    const bell = page.getByRole("banner").getByRole("button", { name: /^Notifications/ });
    const popover = page.getByRole("dialog", { name: "Notifications", exact: true });
    const inboxLink = page.getByRole("main").getByRole("link", { name: "View inbox", exact: true });
    const notification = notice => inbox.locator(`[data-notification-id="${notice.id}"]`);
    const viewResult = async (task, text) => {
      await card(task).waitFor({ state: "detached" });
      const matches = (await results(task)).filter(item => item.state === task.state);
      assert.equal(matches.length, 1, "Expected exactly one notification for " + task.state);
      const [notice] = matches;
      assert.match(notice.id, /^import:[1-9]\d*$/);
      assert.equal(notice.read, false);
      assert.deepEqual(Object.keys(notice).sort(), ["id", "job", "name", "owner", "read", "state", "updated"]);
      assert.equal(notice.owner + "/" + notice.name, task.owner + "/" + task.name);
      await page.getByRole("banner").getByRole("button", { name: /^Notifications \(\d+\)$/ }).waitFor();
      await bell.tap();
      await popover.getByText(text, { exact: true }).waitFor();
      await popover.getByText("No tasks in progress.", { exact: true }).waitFor();
      const rect = await popover.boundingBox();
      assert(rect && rect.x >= 0 && rect.x + rect.width <= 320, "Notification menu exceeds the viewport");
      await bell.tap();
      await inboxLink.tap();
      await page.waitForURL("/notifications");
      const row = notification(notice);
      await row.getByText(text, { exact: true }).waitFor();
      assert(!(await row.innerText()).includes(source));
      assert(await noOverflow(), "Import notification exceeds 320px");
      return row;
    };
    const clickAction = async (task, label, action) => {
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url().endsWith(imports + "/" + task.id + "/" + action) && r.request().method() === "POST"),
        card(task).getByRole("button", { name: label, exact: true }).tap(),
      ]);
      assert.equal(response.status(), 202);
      assert.deepEqual(response.request().postDataJSON(), action === "confirm"
        ? { version: task.version, digest: task.snapshot.digest } : { version: task.version });
      const key = response.request().headers()["idempotency-key"];
      assert(key);
      return key;
    };
    await card(job).getByText("Ready for confirmation", { exact: true }).waitFor();
    assert.deepEqual(await results(job), [], "A preview must not send a completion notification");
    assert.deepEqual((await api(imports + "/active")).jobs, [{ id: job.id, owner: "alice", name: "repo", state: "ready" }]);
    await bell.tap();
    await popover.locator(`a[href="/new/import?job=${job.id}"]`).getByText("Ready for confirmation", { exact: true }).waitFor();
    await bell.tap();
    await card(job).getByText(snap.digest, { exact: false }).waitFor();
    await card(job).getByText("Git LFS · 1 object · 512 bytes", { exact: true }).waitFor();
    assert.equal(await card(job).getByRole("link").count(), 0);
    assert(await noOverflow(), "Preview exceeds 320px");
    await api(url + "/confirm", { version: preview.version, digest: "0".repeat(64) },409);
    await page.reload();
    await clickAction(preview, "Confirm import", "confirm");
    const partial = await until("failed");
    assert.equal(partial.error,"history");
    assert(partial.gitVerified && partial.imported === 5 && partial.excluded === 2, JSON.stringify(partial));
    const failedRow = await viewResult(partial, "Import failed for alice/repo");
    assert.deepEqual(await notices(other), []);
    const privateLink = await otherContext.newPage();
    try {
      await privateLink.goto("/new/import?job=" + job.id);
      await privateLink.getByText("Import task unavailable or expired.", { exact: true }).waitFor();
      assert.equal(await privateLink.getByRole("article", { name: "alice/repo", exact: true }).count(), 0);
    } finally { await privateLink.close(); }
    await failedRow.getByRole("link").tap();
    await page.waitForURL("/new/import?job=" + job.id);
    await card(job).getByText(/History is incomplete/).waitFor();
    assert(!(await card(job).innerText()).includes(snap.digest));
    assert.equal((await results(job))[0].read, true);
    await page.reload();
    const retryKey = await clickAction(partial, "Retry", "retry");
    // 重放同一个浏览器请求，核对幂等键只会启动一次续传。
    await api(url + "/retry", { version: partial.version }, 202, "POST", retryKey);
    const done = await until("done");
    assert.equal(done.repoId, partial.repoId);
    assert.equal(done.attempts, partial.attempts + 1);
    assert.deepEqual([done.imported,done.excluded,done.mappings],[7,3,7]);
    const doneRow = await viewResult(done, "Imported alice/repo");
    assert.deepEqual((await results(done)).map(item => [item.state, item.read]), [["done", false], ["failed", true]]);
    await doneRow.getByRole("link").tap();
    await page.waitForURL(url => url.pathname === "/alice/repo");
    assert.equal((await results(job))[0].read, true);
    assert(!(await notices(api, true)).some(item => item.job === job.id));
    const detail = await api("/api/repos/alice/repo/pulls/2");
    assert(JSON.stringify(detail).includes("Historical change"));
    assert(!JSON.stringify(detail).includes("Excluded"));
    await page.goto("/alice/repo/pulls/2");
    await page.getByText("Historical change", {exact:true}).first().waitFor();
    assert((await page.locator("body").innerText()).includes("merge note"));
    const ghesJob = (await api(imports, { ...options, name: "enterprise-demo", source: ghes + "/example/demo", credentialId: enterprise.id }, 202)).job;
    const ghesUrl = imports + "/" + ghesJob.id;
    const ready = await until("ready", ghesUrl);
    assert.equal(ready.snapshot.lfsBytes, "512");
    await api(ghesUrl + "/confirm", { version: ready.version, digest: ready.snapshot.digest }, 202);
    const completed = await until("done", ghesUrl);
    assert(completed.gitVerified && completed.mappings === 1 && completed.imported === 1);
    for (const request of ["ghes/info/refs", "ghes/git-upload-pack", "ghes/info/lfs/objects/batch", "ghes-api/labels"]) assert(seen.includes(request));

    const listed = await api(imports + "/repositories?credentialId=" + httpCredential.id);
    assert.equal(listed.repositories.length, 1);
    const httpRepository = listed.repositories[0];
    assert.equal(httpRepository.source, httpBase + "/group/sub/repo.git");
    assert.equal(httpRepository.branch, "trunk");
    const httpOptions = { ...options, name: "http-demo", source: httpRepository.source, credentialId: httpCredential.id };
    for (const [changes, code] of [
      [{ credentialId: id }, "IMPORT_CREDENTIAL_MISMATCH"],
      [{ source }, "IMPORT_CREDENTIAL_MISMATCH"],
      [{ source: httpBase + "-other/group/sub/repo" }, "IMPORT_CREDENTIAL_MISMATCH"],
      [{ source: httpRepository.source.replace(/^http:/, "https:") }, "IMPORT_CREDENTIAL_MISMATCH"],
      [{ owner: "" }, "IMPORT_OWNER_INVALID"],
      [{ name: "" }, "IMPORT_NAME_INVALID"],
      [{ branch: "/bad" }, "IMPORT_BRANCH_INVALID"],
    ]) assert.equal((await api(imports, { ...httpOptions, ...changes }, 400)).code, code);
    // Git 成功后注入一次 LFS 503。重试必须重新核权、下载 LFS，且不能再次传输整个包。
    previewGate.failBatch = true;
    const httpJob = (await api(imports, httpOptions, 202)).job;
    const httpUrl = imports + "/" + httpJob.id;
    const lfsFailure = await until("failed", httpUrl);
    assert.equal(lfsFailure.error, "lfs");
    assert(!lfsFailure.snapshot && !lfsFailure.repoId);
    assert.equal(previewGate.packs, 1);
    await other(httpUrl, undefined, 404);
    previewGate.failBatch = false;
    const startRetry = seen.length;
    await page.goto("/new/import?job=" + httpJob.id);
    await clickAction(lfsFailure, "Retry", "retry");
    const httpReady = await until("ready", httpUrl);
    assert.equal(httpReady.attempts, lfsFailure.attempts + 1);
    assert.equal(previewGate.packs, 1);
    for (const step of ["http/info/refs", "http/git-upload-pack", "http/info/lfs/objects/batch", "http/info/lfs/objects/" + oid]) {
      assert(seen.slice(startRetry).includes(step), "Missing request on retry " + step);
    }
    assert.deepEqual([httpReady.snapshot.branch, httpReady.snapshot.lfsCount, httpReady.snapshot.lfsBytes], ["trunk", 1, "512"]);
    await api(httpUrl + "/confirm", { version: httpReady.version, digest: httpReady.snapshot.digest }, 202);
    const httpDone = await until("done", httpUrl);
    assert.deepEqual([httpDone.gitVerified, httpDone.imported, httpDone.excluded, httpDone.mappings], [true, 7, 3, 7]);
    for (const step of ["http-api/", "http/info/refs", "http/git-upload-pack", "http/info/lfs/objects/batch",
      "http/info/lfs/objects/" + oid, "http-api/42/labels", "http-api/42/merge_requests/7/notes"]) {
      assert(seen.includes(step), "Missing GitLab HTTP request " + step);
    }

    // 关闭页面以排除前端轮询的影响。先暂停真实的 Git 读取，核对取消使用原始入队 ID。
    await page.goto("about:blank");
    const expiring = await login(alice);
    const peerCredential = (await other(credentials, { provider: "gitlab-self-managed", instance: base, label: "reader-source", token }, 201)).credentials[0];
    const db = new DatabaseSync(path.join(temporary, "session.sqlite.imports"));
    const platform = coreDatabase.open();
    const blockers = [randomUUID(), randomUUID()];
    let queued, expired, legacy, peer;
    try {
      db.exec("PRAGMA busy_timeout=5000");
      const stored = db.prepare("SELECT state, lease FROM imports WHERE id=?");
      const taskState = platform.prepare("SELECT state FROM platform_tasks WHERE id=?");
      previewGate.paused = true;
      try {
        const cancelling = (await api(imports, { ...options, name: "cancel-during-preview" }, 202)).job;
        for (let n = 0; n < 120 && !previewGate.reached; n++) await delay(100);
        assert(previewGate.reached, "Git preview never reached the source");
        const running = JSON.parse(stored.get(cancelling.id).state);
        assert.equal(running.state, "checking");
        assert(running.version > cancelling.version);
        assert.equal(taskState.get(running.platformId).state, "running");
        const cancelKey = randomUUID();
        const cancel = () => api(imports + "/" + cancelling.id + "/cancel", { version: running.version }, 202, "POST", cancelKey);
        const cancelled = await cancel();
        assert.equal(cancelled.job.state, "cancelled");
        assert.equal(taskState.get(running.platformId).state, "cancelled");
        // 模拟平台未收到取消请求。重放相同请求应补发取消，不再推进本地版本。
        assert.equal(platform.prepare(`UPDATE platform_tasks SET state='running',lease_until=?,lease_token=?
          WHERE id=? AND state='cancelled'`).run(Math.floor(Date.now() / 1000) + 60, randomUUID(), running.platformId).changes, 1);
        assert.equal((await cancel()).job.version, cancelled.job.version);
        assert.equal(taskState.get(running.platformId).state, "cancelled");
        assert.deepEqual((await results(cancelling)).map(item => item.state), ["cancelled"]);
      } finally { previewGate.paused = false; }

      // 在一次性 Rust 平台任务库中占满两个导入槽位，让两个账号的真实预检都排队。
      const now = Math.floor(Date.now() / 1000);
      const occupy = platform.prepare(`INSERT INTO platform_tasks(id,actor,kind,payload,state,attempts,created,updated,lease_until,lease_token)
        VALUES(?,'alice','repository.import','{}','running',1,?,?,?,?)`);
      for (const id of blockers) occupy.run(id, now, now, now + 90, randomUUID());
      queued = (await api(imports, { ...options, name: "restart-preview" }, 202)).job;
      expired = (await expiring.api(imports, { ...options, name: "expired-preview" }, 202)).job;
      peer = (await other(imports, { ...options, owner: "reader", name: "reader-preview", credentialId: peerCredential.id }, 202)).job;
      legacy = (await api(imports, { ...options, name: "legacy-preview" }, 202)).job;
      const exhausted = (await api(imports, { ...options, name: "retry-limit" }, 202)).job;
      const exhaustedId = JSON.parse(stored.get(exhausted.id).state).platformId;
      const old = Date.now() - 3600_000;
      const seedExpired = () => {
        const row = db.prepare("SELECT account,digest,state FROM imports WHERE id=?").get(queued.id);
        const id = randomBytes(16).toString("hex");
        const state = { ...JSON.parse(row.state), id, name: "expired-" + id, state: "ready", checkedAt: old,
          updated: old, taskSession: undefined, waitingFor: undefined, snapshot: JSON.parse(stored.get(job.id).state).snapshot };
        db.prepare("INSERT INTO imports VALUES(?,?,?,?,?,?,?,?)")
          .run(id, row.account, randomUUID(), row.digest, state.version, 0, old, JSON.stringify(state));
        return id;
      };
      const outdated = [];
      await restartWeb(() => {
        for (const task of [queued, expired, peer, legacy, exhausted]) {
          const row = stored.get(task.id);
          assert.equal(row.lease, 0);
          const state = JSON.parse(row.state);
          assert.equal(state.state, "queued");
          assert(state.taskSession, "Missing task session binding");
          assert(!sensitive.some(value => row.state.includes(value)), "Plaintext credential in queue");
        }
        // 仅注入最后一次尝试的失效租约，由 Rust 自行判定终态，Web 须在无人访问时对账。
        assert.equal(platform.prepare(`UPDATE platform_tasks SET state='running',attempts=5,lease_until=?,lease_token=?
          WHERE id=? AND state='queued'`).run(now - 1, randomUUID(), exhaustedId).changes, 1);
        for (let n = 0; n < 18; n++) outdated.push(seedExpired());
        // 模拟升级前未封存原会话的记录。
        assert.equal(db.prepare("UPDATE imports SET state=json_remove(state,'$.taskSession') WHERE id=?").run(legacy.id).changes, 1);
        // 停机期间仅让第二个会话过期，保留同一账号的首个会话和 reader 的会话。
        const sessions = new DatabaseSync(path.join(temporary, "session.sqlite"));
        try {
          const update = sessions.prepare("UPDATE web_sessions SET idle_expires_at=0 WHERE id_hash=? AND login='alice'");
          assert.equal(update.run(expiring.sessionHash).changes, 1);
        } finally { sessions.close(); }
      });
      assert.equal(platform.prepare("DELETE FROM platform_tasks WHERE id IN (?,?)").run(...blockers).changes, 2);
      // 启动时与下一轮定时清理均需回收过期快照。
      for (const id of outdated) assert.equal(JSON.parse(stored.get(id).state).error, "expired");
      const periodic = seedExpired();
      // 仅通过 SQLite 观察状态，防止读取导入 API 意外唤醒队列。
      for (const [task, expected, error] of [[queued, "ready"], [expired, "failed", "interrupted"], [peer, "ready"],
        [legacy, "failed", "interrupted"], [exhausted, "failed", "unavailable"], [{ id: periodic, name: "periodic" }, "failed", "expired"]]) {
        for (let n = 0; ; n++) {
          const row = stored.get(task.id);
          const state = JSON.parse(row.state);
          if (n < 160 && (["queued", "checking"].includes(state.state) || task.id === periodic && state.state === "ready")) {
            await delay(150);
            continue;
          }
          assert.equal(state.state, expected, "Unattended recovery of " + task.name + " reached " + state.state);
          assert.equal(row.lease, 0);
          assert.equal(state.attempts, 0);
          assert(!("taskSession" in state), "Task session kept after leaving the queue");
          if (expected === "ready") assert.equal(state.snapshot.digest, snap.digest);
          else assert.equal(state.error, error);
          break;
        }
      }
      assert.equal(taskState.get(exhaustedId).state, "failed");
      const unattended = await notices(api, true);
      for (const id of [...outdated, periodic, expired.id, legacy.id, exhausted.id]) {
        assert.deepEqual(unattended.filter(item => item.job === id).map(item => item.state), ["failed"]);
      }
      assert.deepEqual(await notices(other), []);
      assert.deepEqual((await results(job)).map(item => item.read), [true, true]);
    } finally { platform.close(); db.close(); }
    assert((await api(imports)).credentials.some(row => row.id === httpCredential.id && row.instance === httpBase));
    await page.goto("/new/import");
    assert.equal(await card(job).count(), 0);
    assert.equal(await card(expired).count(), 0);
    assert.equal(await page.getByText("Recent imports", { exact: true }).count(), 0);
    await credential.tap();
    await option("http-gitlab · Self-managed GitLab").tap();
    await page.locator("form").getByRole("status").filter({ hasText: /HTTP/ }).waitFor();
    await sourceRepository.tap();
    await option("group/sub/repo · trunk").tap();
    assert.equal(await destination.inputValue(), "repo");
    assert.equal(await page.locator("input[name=branch]").inputValue(), "trunk");
    const queuedUrl = imports + "/" + queued.id;
    const expiredUrl = imports + "/" + expired.id;
    await other(queuedUrl, undefined, 404);
    await other(expiredUrl, undefined, 404);
    const peerUrl = imports + "/" + peer.id;
    await api(peerUrl, undefined, 404);
    const peerReady = (await other(peerUrl)).job;
    assert.equal(peerReady.state, "ready");
    await other(peerUrl + "/cancel", { version: peerReady.version }, 202);
    const peerNotices = await notices(other, true);
    assert.deepEqual(peerNotices.map(item => [item.job, item.state]), [[peer.id, "cancelled"]]);
    assert.deepEqual(await results(peer), []);
    await api("/api/notifications/read", { id: peerNotices[0].id }, 204);
    assert.deepEqual(await notices(other, true), peerNotices);
    // 后续仓库通知套件复用 reader。只清除此临时账号的测试任务，验证通知随任务过期。
    const cleanup = new DatabaseSync(path.join(temporary, "session.sqlite.imports"));
    try {
      cleanup.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000");
      assert.equal(cleanup.prepare("DELETE FROM imports WHERE id=?").run(peer.id).changes, 1);
    } finally { cleanup.close(); }
    assert.deepEqual(await notices(other), []);
    const legacyUrl = imports + "/" + legacy.id;
    const unbound = (await api(legacyUrl)).job;
    await api(legacyUrl + "/retry", { version: unbound.version }, 202);
    const retried = await until("ready", legacyUrl);
    assert.equal(retried.attempts, 1);
    await api(legacyUrl + "/cancel", { version: retried.version }, 202);
    const interrupted = (await api(expiredUrl)).job;
    assert.deepEqual([interrupted.state, interrupted.error, interrupted.attempts], ["failed", "interrupted", 0]);
    const recovered = (await api(queuedUrl)).job;
    assert.equal(recovered.state, "ready");
    assert.equal(recovered.snapshot.digest, snap.digest);
    assert.equal(recovered.attempts, 0);
    await clickAction(recovered, "Cancel", "cancel");
    const cancelled = (await api(queuedUrl)).job;
    assert.equal(cancelled.state, "cancelled");
    await viewResult(cancelled, "Cancelled import of alice/restart-preview");
    const marked = page.waitForResponse(r => r.url().endsWith("/api/notifications/read") && r.request().method() === "POST");
    await inbox.getByRole("button", { name: "Mark all as read", exact: true }).tap();
    assert.equal((await marked).status(), 204);
    assert.deepEqual(await notices(api, true), []);
    assert.equal((await results(queued))[0].read, true);
    for (const suffix of ["","-wal"]) {
      const data = await readFile(path.join(temporary,"session.sqlite.imports" + suffix)).catch(() => Buffer.alloc(0));
      assert(!sensitive.some(value => data.includes(value)), "Plaintext credential at rest");
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/account/credentials");
    const row = page.getByRole("listitem").filter({ has: page.getByText("enterprise", { exact: true }) });
    await row.getByRole("button", { name: "Delete" }).click();
    await row.getByText("Delete this credential?").waitFor();
    await row.getByRole("button", { name: "Delete" }).click();
    await row.waitFor({ state: "detached" });
    for (const c of [...saved, extra].filter(c => c.id !== enterprise.id)) await api(credentials,{id: c.id, version: c.version, remove:true},200,"PATCH");
    assert.equal((await api(credentials)).credentials.length,0);
    return { gitRefs: 4, lfsBytes: 512, historyMappings: done.mappings, excluded: done.excluded, resumed: true,
      inboxResults: true, inboxReadIsolation: true, queuedAfterRestart: true, unattendedRecovery: true, expiredSessionRejected: true,
      crossAccountRecovery: true, legacyRetry: true, runningCancellation: true, cancellationReplay: true,
      exhaustedTaskRecovered: true, expiredPreviewsRecovered: 18, periodicCleanup: true,
      credentialTypes: 4, credentialValidation: true, ghesMappings: completed.mappings, customMenus: true,
      gitlabProxyAndPagination: true, incrementalPreviewRetry: true, httpGitlabMappings: httpDone.mappings, httpGitlabLfsBytes: Number(httpReady.snapshot.lfsBytes), httpGitlabAfterRestart: true };
  } finally { await browser.close(); }
}
