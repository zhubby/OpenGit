/**
 * [INPUT]: 一次性 TLS、临时平台任务库、临时账号及本地 Git、导入进程和生产 Web。
 * [OUTPUT]: 四类凭证、键盘与触屏菜单、重启后跨账号无人值守恢复、旧任务和过期会话隔离、真实 Git、LFS 和协作历史恢复断言，不回显凭证。
 * [POS]: 独立回环 HTTPS 来源，模拟自建 GitLab 和 GHES，不访问第三方私有项目。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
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
      const picker = dialog().getByRole("combobox", { name: "托管平台", exact: true });
      await picker.tap();
      await page.getByRole("option", { name: platform, exact: true }).tap();
      await dialog().locator("input[name=instance]").fill(address);
      await dialog().locator("input[name=label]").fill(label);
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
  const ghesToken = randomBytes(32).toString("hex");
  secrets.add(token);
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
  let rejected = false, base;
  const tlsConfig = { key: await readFile(path.join(tls,"tls.key")), cert: await readFile(path.join(tls,"tls.crt")) };
  const upstream = https.createServer(tlsConfig, async (req, res) => {
    const url = new URL(req.url, base);
    const json = data => { res.setHeader("Content-Type","application/json"); res.end(JSON.stringify(data)); };
    const fail = status => { res.writeHead(status); res.end(); };
    const api = "/api/v4/projects/";
    const projects = "/api/v4/projects";
    const enterprise = url.pathname.startsWith("/ghes/");
    const repo = enterprise ? "/ghes/example/demo.git" : "/group/sub/repo.git";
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
        if (req.method !== "GET" || req.headers["private-token"] !== token) return fail(403);
        const route = url.pathname === projects ? "" : url.pathname.slice(api.length);
        seen.push(route);
        if (!route) return json([{ id: 42, path: "repo", path_with_namespace: "group/sub/repo", http_url_to_repo: base + "/group/sub/repo.git", default_branch: "trunk", description: "Imported fixture", visibility: "private" }]);
        if (route.toLowerCase() === "group%2fsub%2frepo") return json({ id: 42, path_with_namespace: "group/sub/repo" });
        if (url.searchParams.get("per_page") !== "10") return fail(400);
        const row = { project_id: 42, created_at: "2025-02-01T00:00:00Z", author: { id: 9, username: "carol" }, iid: 7, state: "opened" };
        if (route === "42/labels") {
          const first = url.searchParams.get("page") === "1";
          if (first) {
            res.setHeader("link", "<" + base + "/api/v4/projects/42/labels?per_page=10&page=2>; rel=\"next\"");
            res.setHeader("x-next-page","2");
          }
          return json([{ id: first ? 1 : 2, name: first ? "bug" : "patch", color: "#cccccc" }]);
        }
        if (route === "42/milestones") return json([{ id: 3, title: "launch", state: "active" }]);
        if (route === "42/issues") return json([{ ...row, id: 4, title: "Public issue", confidential: false, labels: ["patch"] },
          { ...row, id: 5, iid: 8, confidential: true, title: "Excluded issue" }]);
        if (route === "42/merge_requests") {
          if (!rejected) { rejected = true; return fail(503); }
          return json([{ ...row, id: 6, title: "Historical change", source_branch: "gone", target_branch: "trunk" }]);
        }
        if (["42/issues/7/notes","42/merge_requests/7/notes"].includes(route)) {
          const note = { ...row, id: 12, noteable_iid: 7, system: false, internal: false };
          return json([{...note, body: route.includes("issues") ? "issue note" : "merge note"},
            {...note, id: 13, internal: true, body: "Excluded note"}]);
        }
        return fail(404);
      }
      if (!url.pathname.startsWith(repo + "/") || req.headers.authorization !== "Basic " + Buffer.from(enterprise ? "x-access-token:" + ghesToken : "oauth2:" + token).toString("base64")) return fail(401);
      const suffix = url.pathname.slice(repo.length);
      seen.push(enterprise ? "ghes" + suffix : suffix);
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
  });
  const socketDir = await mkdtemp("/tmp/og-import-");
  await new Promise((resolve,reject) => { upstream.once("error", reject); upstream.listen(0,"127.0.0.1",resolve); });
  base = "https://127.0.0.1:" + upstream.address().port;
  const ghes = new URL("/ghes", base).href;
  const config = { WEB_IMPORT_SOCKET: path.join(socketDir,"worker.sock"),
    WEB_IMPORT_GITLAB_CA: path.join(tls,"ca.crt"), WEB_IMPORT_GHES_CA: path.join(tls,"ca.crt") };
  const worker = daemon(binary("opengit-import"), [], { PATH: env.PATH, ...config, OPENGIT_GRPC_TARGET: host, OPENGIT_GRPC_CA_FILE: config.WEB_IMPORT_GITLAB_CA,
    WEB_IMPORT_LFS_ORIGIN: "https://" + git, WEB_IMPORT_DIR: path.join(temporary,"worker") });
  return {
    worker, config, ready: () => ready(async () => (await stat(config.WEB_IMPORT_SOCKET)).isSocket(), worker,"Import worker"),
    test: async args => {
      try { return await test({ ...args, token, base, ghes, ghesToken, seen, temporary }); }
      catch (e) { console.error("Import fixture requests", seen); throw e; }
    },
    async close() { upstream.closeAllConnections(); await new Promise(resolve => upstream.close(resolve)); await rm(socketDir,{ recursive: true, force: true }); },
  };
}

async function test({ origin, token, base, ghes, ghesToken, seen, temporary, alice, reader, restartWeb }) {
  const browser = await chromium.launch();
  try {
    const sensitive = [token, ghesToken, alice, reader];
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
        return (await response.json()).data;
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
      await chooseProvider(providerName);
      if (address) await dialog().locator("input[name=instance]").fill(address);
      await dialog().locator("input[name=label]").fill(label);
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
    const saved = (await api(credentials)).credentials;
    const enterprise = saved.find(c => c.label === "enterprise");
    assert.deepEqual(saved.map(c => c.provider).sort(), ["ghes", "github", "gitlab", "gitlab-self-managed"]);
    assert.equal(saved.find(c => c.id === id).version, version);
    assert(await noOverflow(), "Credential list exceeds 320px");
    for (const site of [{ provider: "ghes", instance: base }, { provider: "gitlab-self-managed", instance: ghes },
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
    await api(imports,{ ...options, source: "https://github.com/example/repo" },400);
    await other(imports,options,400);
    assert.equal((await api(imports)).enabled,true);
    await page.goto("/repos/import");
    assert.equal(await page.locator("form select").count(), 0);
    const credential = combo("Choose a source credential");
    assert.equal(await credential.textContent(), "Select a saved third-party credential");
    const repositoriesResponse = page.waitForResponse(response => response.url().includes("/api/imports/repositories?credentialId=") && response.request().method() === "GET");
    await credential.tap();
    await option("read-only · Self-managed GitLab").tap();
    await repositoriesResponse;
    const sourceRepository = combo("Source repository");
    await sourceRepository.tap();
    await option("group/sub/repo · trunk").tap();
    assert.equal(await credential.textContent(), "read-only · Self-managed GitLab");
    await api(imports, { ...options, source: ghes + "/example/demo" }, 400);
    await api(imports, { ...options, source: base + "-other/group/sub/repo" }, 400);
    await combo("Destination owner").tap();
    await option("alice").tap();
    await page.locator("input[name=history]").check();
    const created = page.waitForResponse(r => r.url().endsWith(imports) && r.request().method() === "POST");
    await page.locator("form button[type=submit]").click();
    const job = (await (await created).json()).data.job;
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
    await page.goto("/repos/alice/repo/pulls/2");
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
      });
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
      credentialTypes: 4, ghesMappings: completed.mappings, customMenus: true };
  } finally { await browser.close(); }
}
