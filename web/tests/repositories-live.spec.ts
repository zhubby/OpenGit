/**
 * [INPUT]: 临时真实 TLS OpenGit、本人和外人 Token 以及可丢弃实例。
 * [OUTPUT]: 建仓、基础设置、空仓、越权与浏览器操作的非跳过验收。
 * [POS]: 第一批仓库闭环回归，仅修改 runner 创建的临时资源。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, type APIRequestContext, type Browser } from "@playwright/test";
import { openGitClient } from "../lib/opengit/grpc";

const tokenFile = process.env.OPENGIT_TEST_TOKEN_FILE;
const outsiderFile = process.env.OPENGIT_TEST_OUTSIDER_TOKEN_FILE;
const configured = Boolean(tokenFile && outsiderFile && process.env.OPENGIT_TEST_ALLOW_WRITES === "1");
test.skip(!configured, "Requires the disposable live acceptance environment.");
if (process.env.OPENGIT_TEST_REQUIRE_LIVE === "1" && !configured) throw new Error("Repository acceptance requires real owner and outsider identities.");

async function csrf(request: APIRequestContext) {
  const response = await request.get("/api/auth/csrf"); expect(response.status()).toBe(200);
  return { origin: new URL(response.url()).origin, "x-csrf-token": (await response.json()).data.token };
}
async function actor(browser: Browser, file: string) {
  const context = await browser.newContext({ baseURL: process.env.OPENGIT_TEST_URL, locale: "en", ignoreHTTPSErrors: true });
  const token = readFileSync(file, "utf8").trim();
  const response = await context.request.post("/api/auth/session", { data: { token }, headers: await csrf(context.request) });
  expect(response.status()).toBe(200); return context;
}
const fields = (name: string, readme = true) => ({ owner: "alice", name, description: "Repository workflow acceptance", branch: "main", internal: false, readme });
const unique = () => `web-create-${crypto.randomUUID().slice(0, 12)}`;

test("creates a real repository and updates version-bound settings", async ({ browser }) => {
  const context = await actor(browser, tokenFile!);
  try {
    const name = unique(); const headers = await csrf(context.request);
    const created = await context.request.post("/api/repos", { headers, data: fields(name) });
    expect(created.status(), await created.text()).toBe(201);
    const repository = (await created.json()).data.repository;
    expect(repository).toMatchObject({ owner: "alice", name, role: "5", branch: "main" });
    expect(repository.version).toMatch(/^[1-9][0-9]*$/);
    const readme = await context.request.get(`/api/repos/alice/${name}/code?action=file&revision=main&path=README.md`);
    expect(readme.status()).toBe(200);
    const updated = await context.request.patch(`/api/repos/alice/${name}`, { headers, data: { version: repository.version, description: "Updated description" } });
    expect(updated.status(), await updated.text()).toBe(200);
    expect((await updated.json()).data.repository.description).toBe("Updated description");
    const stale = await context.request.patch(`/api/repos/alice/${name}`, { headers, data: { version: repository.version, description: "Must not overwrite" } });
    expect(stale.status()).toBe(409);
    const page = await context.newPage(); await page.goto(`/repos/alice/${name}/settings`);
    await expect(page.getByLabel("Description", { exact: true })).toHaveValue("Updated description");
  } finally { await context.close(); }
});

test("rejects duplicate, malformed, cross-account and CSRF-free creation", async ({ browser }) => {
  const context = await actor(browser, tokenFile!);
  try {
    const name = unique(); const headers = await csrf(context.request);
    expect((await context.request.post("/api/repos", { headers, data: fields(name) })).status()).toBe(201);
    expect((await context.request.post("/api/repos", { headers, data: fields(name) })).status()).toBe(409);
    for (const data of [{ ...fields(unique()), owner: "outsider" }, { ...fields(unique()), name: "../bad" }, { ...fields(unique()), branch: "bad..ref" }, { ...fields(unique()), admin: true }]) {
      const result = await context.request.post("/api/repos", { headers, data });
      expect([400, 403]).toContain(result.status());
    }
    expect((await context.request.post("/api/repos", { data: fields(unique()) })).status()).toBe(403);
  } finally { await context.close(); }
});

test("shows an empty repository and refuses outsider settings", async ({ browser }) => {
  const owner = await actor(browser, tokenFile!); const outsider = await actor(browser, outsiderFile!);
  try {
    const name = unique();
    const result = await owner.request.post("/api/repos", { headers: await csrf(owner.request), data: fields(name, false) });
    expect(result.status(), await result.text()).toBe(201);
    const page = await owner.newPage();
    expect((await page.goto(`/repos/alice/${name}`))?.status()).toBe(200);
    await expect(page.getByText("This repository is empty.", { exact: true })).toBeVisible();
    await page.goto(`/repos/alice/${name}/settings`);
    await page.getByLabel("Description", { exact: true }).fill("Updated empty repository");
    await page.getByRole("button", { name: "Save settings", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "Settings saved." })).toBeVisible();
    const current = (await (await owner.request.get(`/api/repos/alice/${name}`)).json()).data.repository;
    expect(current.description).toBe("Updated empty repository");
    const invalidBranch = await owner.request.patch(`/api/repos/alice/${name}`, { headers: await csrf(owner.request), data: { version: current.version, branch: "missing" } });
    expect(invalidBranch.status()).toBe(404);
    const denied = await outsider.request.patch(`/api/repos/alice/${name}`, { headers: await csrf(outsider.request), data: { version: (await result.json()).data.repository.version, description: "Forbidden" } });
    expect(denied.status()).toBe(404);
  } finally { await owner.close(); await outsider.close(); }
});

test("creates a repository through the compact Chinese browser form", async ({ browser }) => {
  const context = await browser.newContext({ baseURL: process.env.OPENGIT_TEST_URL, locale: "zh-CN", viewport: { width: 320, height: 700 }, ignoreHTTPSErrors: true });
  try {
    const response = await context.request.post("/api/auth/session", { headers: await csrf(context.request), data: { token: readFileSync(tokenFile!, "utf8").trim() } });
    expect(response.status()).toBe(200);
    const page = await context.newPage(); await page.goto("/repos/new");
    const name = unique(); await page.getByLabel("仓库名称", { exact: true }).fill(name);
    await page.getByLabel("描述", { exact: true }).fill("真实中文建仓");
    await page.getByRole("button", { name: "创建仓库", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/repos/alice/${name}$`));
    await expect(page.getByText("真实中文建仓", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally { await context.close(); }
});

test("renders repository and Issue records after the first 200 without invented statistics", async ({ browser }) => {
  test.setTimeout(120_000);
  const client = openGitClient(); const login = `pages-${crypto.randomUUID().slice(0, 8)}`;
  const credential = await client.register({ login, password: crypto.randomUUID() });
  const token = String(credential.token);
  // 数据只存在于本 runner 的临时实例，保持既有四种身份的可见列表不变。
  for (let index = 0; index < 201; index++) await client.createRepository(token, { owner: login, name: `page-${String(index).padStart(3, "0")}`, readme: false });
  const repo = `${login}/page-200`;
  for (let index = 0; index < 201; index++) await client.createIssue(token, { repo, title: `Pagination issue ${index + 1}`, body: "Pagination acceptance" }, undefined, crypto.randomUUID());
  const context = await browser.newContext({ baseURL: process.env.OPENGIT_TEST_URL, locale: "en", ignoreHTTPSErrors: true });
  try {
    expect((await context.request.post("/api/auth/session", { headers: await csrf(context.request), data: { token } })).status()).toBe(200);
    const page = await context.newPage(); await page.goto("/repos");
    await expect(page.getByRole("link", { name: `Open repository ${repo}`, exact: true })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "201 of 201 repositories" })).toBeVisible();
    await expect(page.getByText("Update time unavailable").first()).toBeVisible();
    await page.goto(`/repos/${repo}/issues`);
    await expect(page.getByRole("link", { name: /Pagination issue 201/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "Open 201", exact: true })).toBeVisible();
    expect(await page.getByRole("link", { name: /Pagination issue 201/ }).innerText()).not.toContain("0 comments");
  } finally { await context.close(); }
});


test("pushes and clones a repository created through the real Web API", async ({ browser }) => {
  const context = await actor(browser, tokenFile!); const temporary = await mkdtemp(path.join(tmpdir(), "opengit-web-git-"));
  try {
    const name = unique(); expect((await context.request.post("/api/repos", { headers: await csrf(context.request), data: fields(name) })).status()).toBe(201);
    const env = { ...process.env, PATH: `${path.resolve("../target/release")}${path.delimiter}${process.env.PATH}`, OPENGIT_HOST: process.env.OPENGIT_GRPC_TARGET!, OPENGIT_TOKEN: readFileSync(tokenFile!, "utf8").trim(), OPENGIT_CA: process.env.OPENGIT_GRPC_CA_FILE!, OPENGIT_CONFIG_DIR: path.join(temporary, "cli"), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" };
    const git = (args: string[], cwd = temporary) => promisify(execFile)("git", args, { cwd, env, timeout: 20000 });
    const remote = `opengit://${env.OPENGIT_HOST}/alice/${name}`; await git(["clone", remote, "source"]);
    const source = path.join(temporary, "source"); await writeFile(path.join(source, "from-git.txt"), "Web-created repository accepts native Git push\n");
    await git(["add", "from-git.txt"], source); await git(["-c", "user.name=Web acceptance", "-c", "user.email=acceptance@example.test", "commit", "-m", "Verify native Git after Web create"], source); await git(["push", "origin", "HEAD:main"], source);
    await git(["clone", remote, "verification"]); expect(await readFile(path.join(temporary, "verification", "from-git.txt"), "utf8")).toBe("Web-created repository accepts native Git push\n");
    const code = await context.request.get(`/api/repos/alice/${name}/code?action=file&revision=main&path=from-git.txt`); expect(code.status()).toBe(200); expect(Buffer.from((await code.json()).data.dataBase64, "base64").toString()).toBe("Web-created repository accepts native Git push\n");
  } finally { await context.close(); await rm(temporary, { recursive: true, force: true }); }
});
