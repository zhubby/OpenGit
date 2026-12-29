/**
 * [INPUT]: 一次性 TLS、临时平台任务库、临时账号及本地 Git、导入进程、HTTP 实例配置和生产 Web。
 * [OUTPUT]: 四类凭证、表单顺序与校验、HTTP 实例授权与撤销、重启后跨账号恢复、旧任务和过期会话隔离、真实 Git、LFS 和协作历史恢复断言，不回显凭证。
 * [POS]: 回环 HTTP 与 HTTPS 来源和协议不一致的克隆地址，模拟自建 GitLab 和 GHES，不访问第三方私有项目。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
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
      ["自建 GitLab", "https://gitlab-two.example.invalid", "custom-gitlab-two"],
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

export async function importFixture({ tls, temporary, daemon, binary, ready, env, host, git, secrets }) {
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
  run("clone","-q","--mirror",".",path.join(temporary, "repo.git"));
  const seen = [];
  let rejected = false;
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
          if (!plain) res.setHeader("x-next-page", "2");
          return json([{ id: 42, path: "repo", path_with_namespace: "group/sub/repo", http_url_to_repo: url.origin.replace(/^https:/, "http:") + repo,
            default_branch: "trunk", description: "Imported fixture", visibility: "private" }]);
        }
        if (route.toLowerCase() === "group%2fsub%2frepo") return json({ id: 42, path_with_namespace: "group/sub/repo" });
        if (url.searchParams.get("per_page") !== "10") return fail(400);
        const row = { project_id: 42, created_at: "2025-02-01T00:00:00Z", author: { id: 9, username: "carol" }, iid: 7, state: "opened" };
        if (route === "42/labels") {
          const first = url.searchParams.get("page") === "1";
          if (first) {
            res.setHeader("link", "<" + instance + "/api/v4/projects/42/labels?per_page=10&page=2>; rel=\"next\"");
            res.setHeader("x-next-page","2");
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
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const input = Buffer.concat(chunks);
      const prefix = "/info/lfs/objects/";
      if (suffix === prefix + "batch" && req.method === "POST" && JSON.parse(input).operation === "download") {
        return json({ objects: [{ oid, size: bytes.length, actions: { download: { href: url.origin + repo + prefix + oid } } }] });
      }
      if (suffix === prefix + oid && req.method === "GET") return res.end(bytes);
      if (!(suffix === "/info/refs" && url.search === "?service=git-upload-pack" || suffix === "/git-upload-pack")) return fail(403);
      const output = execFileSync("git", ["http-backend"], { input, env: { ...isolated,
        GIT_PROJECT_ROOT: temporary, PATH_INFO: "/repo.git" + suffix, GIT_HTTP_EXPORT_ALL: "1",
        QUERY_STRING: url.search.slice(1), REQUEST_METHOD: req.method, CONTENT_TYPE: req.headers["content-type"] || "",
        HTTP_GIT_PROTOCOL: req.headers["git-protocol"] || "", CONTENT_LENGTH: String(input.length) } });
      const start = output.indexOf("\r\n\r\n");
      if (start < 0) return fail(502);
      for (const header of output.subarray(0,start).toString().split("\r\n")) {
        const split = header.indexOf(":");
        res.setHeader(header.slice(0,split), header.slice(split + 1).trim());
      }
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
    WEB_IMPORT_GITLAB_HTTP_INSTANCES: httpBase,
    WEB_IMPORT_GITLAB_CA: path.join(tls,"ca.crt"), WEB_IMPORT_GHES_CA: path.join(tls,"ca.crt") };
  const worker = daemon(binary("opengit-import"), [], { PATH: env.PATH, ...config, OPENGIT_GRPC_TARGET: host, OPENGIT_GRPC_CA_FILE: config.WEB_IMPORT_GITLAB_CA,
    WEB_IMPORT_LFS_ORIGIN: "https://" + git, WEB_IMPORT_DIR: path.join(temporary,"worker") });
  return {
    worker, config, ready: () => ready(async () => (await stat(config.WEB_IMPORT_SOCKET)).isSocket(), worker,"Import worker"),
    test: async args => {
      try { return await test({ ...args, token, base, httpBase, httpToken, ghes, ghesToken, seen, oid, temporary }); }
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

async function test({ origin, token, base, httpBase, httpToken, ghes, ghesToken, seen, oid, temporary, alice, reader, restartWeb }) {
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
    const other = (await login(reader)).api;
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
    await instance.fill(httpBase + "-other");
    await submit.click();
    await dialog().locator("input[name=instance][aria-invalid=true]").waitFor();
    await dialog().getByRole("alert").filter({ hasText: /administrator/i }).waitFor();
    assert.equal(writes, 1, "The server should enforce the HTTP instance list");
    assert(await secret.inputValue() === httpToken, "A rejected instance cleared the access token");
    await instance.fill(httpBase + "/");
    await dialog().getByRole("status").filter({ hasText: /HTTP/ }).waitFor();
    assert(await noOverflow(), "Credential form exceeds 320px");
    await submit.click();
    await page.getByText("http-gitlab", { exact: true }).waitFor();
    page.off("request", countWrites);
    assert.equal(writes, 2, "Expected one blocked and one successful HTTP credential submission");
    const saved = (await api(credentials)).credentials;
    const enterprise = saved.find(c => c.label === "enterprise");
    const httpCredential = saved.find(c => c.label === "http-gitlab");
    assert.equal(httpCredential.instance, httpBase);
    assert.deepEqual(saved.map(c => c.provider).sort(), ["ghes", "github", "gitlab", "gitlab-self-managed", "gitlab-self-managed"]);
    assert.equal(saved.find(c => c.id === id).version, version);
    assert(await noOverflow(), "Credential list exceeds 320px");
    for (const site of [{ provider: "ghes", instance: base }, { provider: "gitlab-self-managed", instance: ghes },
      { provider: "ghes", instance: httpBase }, { provider: "gitlab", instance: "http://gitlab.com" },
      { provider: "gitlab-self-managed", instance: httpBase + "-other" },
      { provider: "gitlab-self-managed", instance: new URL(httpBase).origin },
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
    const credential = combo("Choose a source credential");
    assert.equal(await credential.textContent(), "Select a saved third-party credential");
    const repositoriesResponse = page.waitForResponse(response => response.url().includes("/api/imports/repositories?credentialId=") && response.request().method() === "GET");
    await credential.tap();
    await option("read-only · Self-managed GitLab").tap();
    const projects = (await (await repositoriesResponse).json()).data.repositories;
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
    await option("group/sub/repo · trunk").tap();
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
    await api(url + "/confirm", { version: preview.version, digest: "0".repeat(64) },409);
    await api(url + "/confirm", { version: preview.version, digest: snap.digest },202);
    await page.reload();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Import panel exceeds 320px");
    const partial = await until("failed");
    assert.equal(partial.error,"history");
    assert(partial.gitVerified && partial.imported === 5 && partial.excluded === 2, JSON.stringify(partial));
    const retryKey = randomUUID();
    for (let i=0;i<2;i++) await api(url + "/retry",{version:partial.version},202,"POST",retryKey);
    const done = await until("done");
    assert.equal(done.repoId, partial.repoId);
    assert.deepEqual([done.imported,done.excluded,done.mappings],[7,3,7]);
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
      [{ owner: "" }, "IMPORT_OWNER_INVALID"],
      [{ name: "" }, "IMPORT_NAME_INVALID"],
      [{ branch: "/bad" }, "IMPORT_BRANCH_INVALID"],
    ]) assert.equal((await api(imports, { ...httpOptions, ...changes }, 400)).code, code);
    const httpJob = (await api(imports, httpOptions, 202)).job;
    const httpUrl = imports + "/" + httpJob.id;
    const httpReady = await until("ready", httpUrl);
    assert.deepEqual([httpReady.snapshot.branch, httpReady.snapshot.lfsCount, httpReady.snapshot.lfsBytes], ["trunk", 1, "512"]);
    await api(httpUrl + "/confirm", { version: httpReady.version, digest: httpReady.snapshot.digest }, 202);
    const httpDone = await until("done", httpUrl);
    assert.deepEqual([httpDone.gitVerified, httpDone.imported, httpDone.excluded, httpDone.mappings], [true, 7, 3, 7]);
    for (const step of ["http-api/", "http/info/refs", "http/git-upload-pack", "http/info/lfs/objects/batch",
      "http/info/lfs/objects/" + oid, "http-api/42/labels", "http-api/42/merge_requests/7/notes"]) {
      assert(seen.includes(step), "Missing GitLab HTTP request " + step);
    }

    // 浏览器不发起任何页面请求。在一次性 Rust 平台任务库中占满两个导入槽位，让两个账号的真实预检都排队。
    await page.goto("about:blank");
    const expiring = await login(alice);
    const peerCredential = (await other(credentials, { provider: "gitlab-self-managed", instance: base, label: "reader-source", token }, 201)).credentials[0];
    const db = new DatabaseSync(path.join(temporary, "session.sqlite.imports"));
    const platform = new DatabaseSync(path.join(temporary, "data", "meta.db"));
    const blockers = [randomUUID(), randomUUID()];
    let queued, expired, legacy, peer;
    try {
      db.exec("PRAGMA busy_timeout=5000");
      platform.exec("PRAGMA busy_timeout=5000");
      const now = Math.floor(Date.now() / 1000);
      const occupy = platform.prepare(`INSERT INTO platform_tasks(id,actor,kind,payload,state,attempts,created,updated,lease_until,lease_token)
        VALUES(?,'alice','repository.import','{}','running',1,?,?,?,?)`);
      for (const id of blockers) occupy.run(id, now, now, now + 90, randomUUID());
      queued = (await api(imports, { ...options, name: "restart-preview" }, 202)).job;
      expired = (await expiring.api(imports, { ...options, name: "expired-preview" }, 202)).job;
      peer = (await other(imports, { ...options, owner: "reader", name: "reader-preview", credentialId: peerCredential.id }, 202)).job;
      legacy = (await api(imports, { ...options, name: "legacy-preview" }, 202)).job;
      const stored = db.prepare("SELECT state, lease FROM imports WHERE id=?");
      await restartWeb(() => {
        for (const task of [queued, expired, peer, legacy]) {
          const row = stored.get(task.id);
          assert.equal(row.lease, 0);
          const state = JSON.parse(row.state);
          assert.equal(state.state, "queued");
          assert(state.taskSession, "Missing task session binding");
          assert(!sensitive.some(value => row.state.includes(value)), "Plaintext credential in queue");
        }
        // 模拟升级前未封存原会话的记录。
        assert.equal(db.prepare("UPDATE imports SET state=json_remove(state,'$.taskSession') WHERE id=?").run(legacy.id).changes, 1);
        // 停机期间仅让第二个会话过期，保留同一账号的首个会话和 reader 的会话。
        const sessions = new DatabaseSync(path.join(temporary, "session.sqlite"));
        try {
          const update = sessions.prepare("UPDATE web_sessions SET idle_expires_at=0 WHERE id_hash=? AND login='alice'");
          assert.equal(update.run(expiring.sessionHash).changes, 1);
        } finally { sessions.close(); }
      }, { revokeGitlabHttp: true });
      assert.equal(platform.prepare("DELETE FROM platform_tasks WHERE id IN (?,?)").run(...blockers).changes, 2);
      // 仅通过 SQLite 观察状态，防止读取导入 API 意外唤醒队列。
      for (const [task, expected] of [[queued, "ready"], [expired, "failed"], [peer, "ready"], [legacy, "failed"]]) {
        for (let n = 0; ; n++) {
          const row = stored.get(task.id);
          const state = JSON.parse(row.state);
          if (n < 160 && ["queued", "checking"].includes(state.state)) {
            await delay(150);
            continue;
          }
          assert.equal(state.state, expected, "Unattended recovery of " + task.name + " reached " + state.state);
          assert.equal(row.lease, 0);
          assert.equal(state.attempts, 0);
          assert(!("taskSession" in state), "Task session kept after leaving the queue");
          if (expected === "ready") assert.equal(state.snapshot.digest, snap.digest);
          else assert.equal(state.error, "interrupted");
          break;
        }
      }
    } finally { platform.close(); db.close(); }
    const before = seen.filter(step => step.startsWith("http")).length;
    const afterRevoke = await api(credentials);
    assert(afterRevoke.credentials.some(row => row.id === httpCredential.id));
    assert(!afterRevoke.instances.some(row => row.instance === httpBase));
    assert(!(await api(imports)).credentials.some(row => row.id === httpCredential.id));
    assert.equal((await api(imports + "/repositories?credentialId=" + httpCredential.id, undefined, 400)).code, "IMPORT_HTTP_DISABLED");
    assert.equal((await api(imports, { ...httpOptions, name: "disabled-preview" }, 400)).code, "IMPORT_HTTP_DISABLED");
    assert.equal(seen.filter(step => step.startsWith("http")).length, before, "Revoked HTTP source received a request");
    const queuedUrl = imports + "/" + queued.id;
    const expiredUrl = imports + "/" + expired.id;
    await other(queuedUrl, undefined, 404);
    await other(expiredUrl, undefined, 404);
    const peerUrl = imports + "/" + peer.id;
    await api(peerUrl, undefined, 404);
    const peerReady = (await other(peerUrl)).job;
    assert.equal(peerReady.state, "ready");
    await other(peerUrl + "/cancel", { version: peerReady.version }, 202);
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
    await api(queuedUrl + "/cancel", { version: recovered.version }, 202);
    assert.equal((await api(queuedUrl)).job.state, "cancelled");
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
      queuedAfterRestart: true, unattendedRecovery: true, expiredSessionRejected: true,
      crossAccountRecovery: true, legacyRetry: true,
      credentialTypes: 4, credentialValidation: true, ghesMappings: completed.mappings, customMenus: true,
      gitlabProxyAndPagination: true, httpGitlabMappings: httpDone.mappings, httpGitlabLfsBytes: Number(httpReady.snapshot.lfsBytes), httpGitlabRevoked: true };
  } finally { await browser.close(); }
}
