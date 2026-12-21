/**
 * [INPUT]: 一次性 TLS、临时账号及本地 Git、导入进程和生产 Web。
 * [OUTPUT]: 真实 Git、LFS、GitBeaker 与历史断点恢复断言，不回显凭证。
 * [POS]: 独立回环 HTTPS 来源，模拟自建 GitLab，不访问第三方私有项目。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import https from "node:https";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "@playwright/test";

export async function importFixture({ tls, temporary, daemon, binary, ready, env, host, git, secrets }) {
  const token = randomBytes(32).toString("hex");
  secrets.add(token);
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
    const api = "/gitlab/api/v4/projects/";
    const repo = "/gitlab/group/sub/repo.git";
    try {
      if (url.pathname.startsWith(api)) {
        if (req.method !== "GET" || req.headers["private-token"] !== token) return fail(403);
        const route = url.pathname.slice(api.length);
        seen.push(route);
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
      if (!url.pathname.startsWith(repo + "/") || req.headers.authorization !== "Basic " + Buffer.from("oauth2:" + token).toString("base64")) return fail(401);
      const suffix = url.pathname.slice(repo.length);
      seen.push(suffix);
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
  base = "https://127.0.0.1:" + upstream.address().port + "/gitlab";
  const config = { WEB_IMPORT_SOCKET: path.join(socketDir,"worker.sock"), WEB_IMPORT_GITLAB: base, WEB_IMPORT_GITLAB_CA: path.join(tls,"ca.crt") };
  const worker = daemon(binary("opengit-import"), [], { PATH: env.PATH, ...config, OPENGIT_GRPC_TARGET: host, OPENGIT_GRPC_CA_FILE: config.WEB_IMPORT_GITLAB_CA,
    WEB_IMPORT_LFS_ORIGIN: "https://" + git, WEB_IMPORT_DIR: path.join(temporary,"worker") });
  return {
    worker, config, ready: () => ready(async () => (await stat(config.WEB_IMPORT_SOCKET)).isSocket(), worker,"Import worker"),
    test: async args => {
      try { return await test({ ...args, token, base, temporary }); }
      catch (e) { console.error("Import fixture requests", seen); throw e; }
    },
    async close() { upstream.closeAllConnections(); await new Promise(resolve => upstream.close(resolve)); await rm(socketDir,{ recursive: true, force: true }); },
  };
}

async function test({ origin, token, base, temporary, alice, reader }) {
  const browser = await chromium.launch();
  try {
    const login = async personal => {
      const context = await browser.newContext({ baseURL: origin, ignoreHTTPSErrors: true, locale: "en-US", viewport: { width: 320, height: 800 } });
      const request = context.request;
      async function api(url, data, status = 200, method = "POST", key = randomUUID()) {
        const headers = data ? { origin, "x-csrf-token": (await (await request.get("/api/auth/csrf")).json()).data.token } : {};
        if (data && url.startsWith("/api/imports")) headers["idempotency-key"] = key;
        const response = await request.fetch(url, { method: data ? method : "GET", headers, data });
        assert.equal(response.status(), status, url + " HTTP " + response.status());
        assert(!(await response.text()).includes(token), "Source token returned");
        return (await response.json()).data;
      }
      await api("/api/auth/session", { token: personal });
      return { api, context };
    };
    const { api, context } = await login(alice);
    const other = (await login(reader)).api;
    const credentials = "/api/account/credentials";
    const imports = "/api/imports";
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    await page.goto("/account/credentials");
    await page.locator("select[name=instance]").selectOption(base);
    await page.locator("input[name=label]").fill("read-only");
    await page.locator("input[name=token]").fill(randomUUID());
    await page.locator("form:has(input[name=token]) button[type=submit]").click();
    await page.getByText("read-only", { exact: true }).waitFor();
    const [{ id, version }] = (await api(credentials)).credentials;
    assert.equal((await other(credentials)).credentials.length,0);
    await other(credentials, { id, version, remove: true },404,"PATCH");
    const changed = await api(credentials, { id, version, token },200,"PATCH");
    await api(credentials, { id, version, remove: true },409,"PATCH");
    const source = base + "/group/sub/repo";
    const options = { source, owner: "alice", name: "repo", credentialId: id, history: true };
    await api(imports,{ ...options, token },400);
    await api(imports,{ ...options, source: "https://github.com/example/repo" },400);
    await other(imports,options,400);
    assert.equal((await api(imports)).enabled,true);
    await page.goto("/repos/import");
    await page.locator("input[type=url]").fill(source);
    await page.locator("select[name=credentialId]").selectOption(id);
    await page.locator("input[name=history]").check();
    const created = page.waitForResponse(r => r.url().endsWith(imports) && r.request().method() === "POST");
    await page.locator("form:has(input[type=url]) button[type=submit]").click();
    const job = (await (await created).json()).data.job;
    const url = imports + "/" + job.id;
    await other(url,undefined,404);
    const until = async state => {
      let j;
      for (let n = 0; n < 160; n++) {
        j = (await api(url)).job;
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
    await page.reload();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Import panel exceeds 320px");
    await page.locator("article button").first().click();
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
    for (const suffix of ["","-wal"]) {
      const data = await readFile(path.join(temporary,"session.sqlite.imports" + suffix)).catch(() => Buffer.alloc(0));
      assert(!data.includes(token), "Plaintext token at rest");
    }
    await api(credentials,{id,version:changed.credentials[0].version,remove:true},200,"PATCH");
    assert.equal((await api(credentials)).credentials.length,0);
    return { gitRefs: 4, lfsBytes: 512, historyMappings: done.mappings, excluded: done.excluded, resumed: true, credentials: true };
  } finally { await browser.close(); }
}
