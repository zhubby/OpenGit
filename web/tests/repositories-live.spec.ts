/**
 * [INPUT]: 临时真实 TLS OpenGit、本人和外人 Token 以及可丢弃实例。
 * [OUTPUT]: 顶栏建仓、仓库短链接、未知评论数隐藏、导航同步、README 脚注与跳转、多仓保存查询、顶栏代码直达、符号搜索与提交定位、主页推送摘要及跳转、源码高亮、提交作者邮箱匹配与历史、父提交差异、Git 标签移动、排序与星标、空仓、仓库设置标签与访问权限、保存通知与 Webhook 投递验收。
 * [POS]: 第一批仓库闭环回归，仅修改 runner 创建的临时资源。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, type APIRequestContext, type Browser, type Locator } from "@playwright/test";
import { openGitClient } from "../lib/opengit/grpc";
import { checkFootnotes } from "./helpers/footnotes";
import { captureClipboard } from "./helpers/clipboard";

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
async function setOutsiderRole(request: APIRequestContext, name: string, role: "0" | "1" | "4") {
  const response = await request.patch(`/api/repos/alice/${name}/access/collaborators`, {
    headers: await csrf(request), data: { login: "outsider", role },
  });
  expect(response.status()).toBe(204);
}
const fields = (name: string, readme = true) => ({ owner: "alice", name, description: "Repository workflow acceptance", branch: "main", public: false, readme });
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
    const page = await context.newPage();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(`/alice/${name}/settings`);
    const tabs = page.getByRole("tablist");
    const general = tabs.getByRole("tab", { name: "General" });
    const access = tabs.getByRole("tab", { name: "Access", exact: true });
    const webhooks = tabs.getByRole("tab", { name: "Webhooks" });
    const description = page.getByRole("textbox", { name: "Description", exact: true });
    await expect(general).toHaveAttribute("aria-selected", "true");
    await expect(description).toHaveValue("Updated description");
    await expect(page.getByRole("region", { name: "Webhooks" })).toBeHidden();
    const sidebar = await tabs.boundingBox();
    const content = await page.getByRole("tabpanel").boundingBox();
    expect(sidebar!.x + sidebar!.width).toBeLessThanOrEqual(content!.x);
    if (process.env.OPENGIT_TEST_WEBHOOK_REPORT) {
      await expect(page.getByRole("navigation", { name: "Repository navigation" })).toHaveAttribute("data-stream-status", "LIVE");
      await page.screenshot({
        path: path.join(process.env.OPENGIT_TEST_WEBHOOK_REPORT, "repository-settings.png"), fullPage: true,
      });
    }
    await description.fill("Unsaved description");
    await general.press("ArrowDown");
    await expect(access).toBeFocused();
    await expect(access).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tabpanel")).not.toHaveCSS("animation-name", "none");
    await expect(description).toBeHidden();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await access.press("ArrowUp");
    await expect(general).toBeFocused();
    await expect(page.getByRole("tabpanel")).toHaveCSS("animation-name", "none");
    await expect(description).toHaveValue("Unsaved description");
    await page.goBack();
    await expect(access).toHaveAttribute("aria-selected", "true");
    await page.goForward();
    await expect(description).toHaveValue("Unsaved description");
    await webhooks.click();
    await expect(webhooks).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("region", { name: "Webhooks" })).toBeVisible();
    await access.click();
    await expect(page).toHaveURL(`/alice/${name}/settings?tab=access`);
    const username = page.getByRole("form", { name: "Manage collaborators" }).getByLabel("Username");
    await username.fill("reader");
    await general.click();
    await expect(description).toHaveValue("Unsaved description");
    await page.goBack();
    await expect(access).toHaveAttribute("aria-selected", "true");
    await expect(username).toHaveValue("reader");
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
    expect((await page.goto(`/alice/${name}`))?.status()).toBe(200);
    await expect(page.getByText("This repository is empty.", { exact: true })).toBeVisible();
    await expect(page.getByRole("complementary", { name: "Repository information" })).toContainText(fields(name).description);
    await page.goto(`/alice/${name}/settings`);
    await page.getByRole("textbox", { name: "Description", exact: true }).fill("Updated empty repository");
    await page.getByRole("button", { name: "Save settings", exact: true }).click();
    await expect(page.locator('[data-notify="success"]')).toHaveText("Settings saved.");
    const current = (await (await owner.request.get(`/api/repos/alice/${name}`)).json()).data.repository;
    expect(current.description).toBe("Updated empty repository");
    const invalidBranch = await owner.request.patch(`/api/repos/alice/${name}`, { headers: await csrf(owner.request), data: { version: current.version, branch: "missing" } });
    expect(invalidBranch.status()).toBe(404);
    const denied = await outsider.request.patch(`/api/repos/alice/${name}`, { headers: await csrf(outsider.request), data: { version: (await result.json()).data.repository.version, description: "Forbidden" } });
    expect(denied.status()).toBe(404);
  } finally { await owner.close(); await outsider.close(); }
});

test("keeps Stars personal across reloads and preserves watch and mute when toggling", async ({ browser }) => {
  const owner = await actor(browser, tokenFile!);
  const other = await actor(browser, outsiderFile!);
  const name = unique();
  const repo = `alice/${name}`;
  const api = `/api/repos/${repo}`;
  const preference = `${api}/preference`;
  try {
    const headers = await csrf(owner.request);
    expect((await owner.request.post("/api/repos", { headers, data: fields(name) })).status()).toBe(201);
    const initial = { star: false, watch: true, mute: true };
    expect((await owner.request.put(preference, { headers, data: initial })).status()).toBe(200);
    expect((await owner.request.patch(preference, { data: { star: true } })).status()).toBe(403);
    expect((await owner.request.patch(preference, { headers, data: { star: true, mute: false } })).status()).toBe(400);

    const page = await owner.newPage();
    await page.goto("/explore");
    const link = page.getByRole("link", { name: `Open repository ${repo}`, exact: true });
    await expect(link).toBeVisible();
    await expect(page.getByRole("button", { name: "Starred", exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Import repository", exact: true })).toHaveCount(0);
    await expect(page.locator("main select")).toHaveCount(0);
    const sort = page.getByRole("combobox", { name: "Sort repositories" });
    await sort.click();
    await expect(page.getByRole("option", { name: "Most stars" })).toHaveCount(1);
    await page.getByRole("option", { name: "Name A–Z" }).click();
    await expect(sort).toHaveText("Name A–Z");

    async function toggle(star: boolean) {
      await link.click();
      const button = page.getByRole("button", { name: star ? /^Star(?: \d+)?$/ : /^Starred(?: \d+)?$/ });
      await expect(button).toHaveAttribute("aria-pressed", String(!star));
      if (star) {
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await page.route(`**${preference}`, route => route.abort("failed"), { times: 1 });
        await button.click();
        await expect(page.getByRole("main").getByRole("alert")).toContainText("Could not update this star");
        await expect(button).toHaveAttribute("aria-pressed", "false");
        await expect(page.locator("[data-click-spark]")).toHaveCount(0);
      }
      const saved = page.waitForResponse(response => response.url().endsWith(preference) && response.request().method() === "PATCH");
      await button.click();
      expect((await saved).status()).toBe(200);
      await expect(page.getByRole("button", { name: star ? /^Starred(?: \d+)?$/ : /^Star(?: \d+)?$/ })).toHaveAttribute("aria-pressed", String(star));
      expect((await (await owner.request.get(api)).json()).data.preference).toEqual({ ...initial, star });
      await page.getByLabel("alice account", { exact: true }).click();
      await page.getByRole("menuitem", { name: "Stars", exact: true }).click();
      await expect(page).toHaveURL("/stars");
    }

    await toggle(true);
    await expect(link).toBeVisible();
    await page.reload();
    await expect(link).toBeVisible();
    // 双方都能读取同一个私有仓库，另一账号仍应看到自己的空星标列表。
    await setOutsiderRole(owner.request, name, "1");
    try {
      const shared = await other.request.get(api);
      expect(shared.status()).toBe(200);
      expect((await shared.json()).data.preference.star).toBe(false);
      const second = await other.newPage();
      await second.goto("/stars");
      await expect(second.getByText("You haven’t starred any repositories yet.")).toBeVisible();
      await expect(second.getByRole("link", { name: `Open repository ${repo}`, exact: true })).toHaveCount(0);
    } finally { await setOutsiderRole(owner.request, name, "0"); }
    await toggle(false);
    await expect(page.getByText("You haven’t starred any repositories yet.")).toBeVisible();
    await page.reload();
    await expect(page.getByText("You haven’t starred any repositories yet.")).toBeVisible();
    await expect(link).toHaveCount(0);
  } finally { await owner.close(); await other.close(); }
});

test("creates a repository through the compact Chinese browser form", async ({ browser }) => {
  const context = await browser.newContext({ baseURL: process.env.OPENGIT_TEST_URL, locale: "zh-CN", viewport: { width: 320, height: 700 }, hasTouch: true, ignoreHTTPSErrors: true });
  try {
    const response = await context.request.post("/api/auth/session", { headers: await csrf(context.request), data: { token: readFileSync(tokenFile!, "utf8").trim() } });
    expect(response.status()).toBe(200);
    const page = await context.newPage(); await page.goto("/");
    await page.getByLabel("新增", { exact: true }).tap();
    await page.getByRole("link", { name: "新增仓库", exact: true }).tap();
    await expect(page).toHaveURL("/new");
    await expect(page.getByRole("link", { name: "导入仓库", exact: true })).toHaveAttribute("href", "/new/import");
    const name = unique(); await page.getByLabel("仓库名称", { exact: true }).fill(name);
    await page.getByLabel("描述", { exact: true }).fill("真实中文建仓");
    await page.getByRole("button", { name: "创建仓库", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/alice/${name}$`));
    await expect(page.getByText("真实中文建仓", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally { await context.close(); }
});

test("renders repository and Issue records after the first 200 without invented statistics", async ({ browser }) => {
  test.setTimeout(120_000);
  const client = openGitClient(); const login = `pages-${crypto.randomUUID().slice(0, 8)}`;
  const credential = await client.register({ login, email: `${login}@example.test`, password: crypto.randomUUID() });
  const token = String(credential.token);
  // 数据只存在于本 runner 的临时实例，保持既有四种身份的可见列表不变。
  for (let index = 0; index < 201; index++) await client.createRepository(token, { owner: login, name: `page-${String(index).padStart(3, "0")}`, readme: false });
  const repo = `${login}/page-200`;
  for (let index = 0; index < 201; index++) await client.createIssue(token, { repo, title: `Pagination issue ${index + 1}`, body: "Pagination acceptance" }, undefined, crypto.randomUUID());
  const context = await browser.newContext({ baseURL: process.env.OPENGIT_TEST_URL, locale: "en", ignoreHTTPSErrors: true });
  try {
    expect((await context.request.post("/api/auth/session", { headers: await csrf(context.request), data: { token } })).status()).toBe(200);
    const page = await context.newPage(); await page.goto("/explore");
    await expect(page.getByRole("link", { name: `Open repository ${repo}`, exact: true })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "201 of 201 repositories" })).toBeVisible();
    await expect(page.locator("main time").first()).toBeVisible();
    await page.goto(`/${repo}/issues`);
    await expect(page.getByRole("link", { name: /Pagination issue 201/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "Open 201", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: /Pagination issue 201/ })).not.toHaveAccessibleName(/comments/i);
  } finally { await context.close(); }
});

function gitFixture(temporary: string, name: string) {
  const env = {
    ...process.env, PATH: `${path.resolve("../target/release")}${path.delimiter}${process.env.PATH}`,
    OPENGIT_HOST: process.env.OPENGIT_GRPC_TARGET!, OPENGIT_TOKEN: readFileSync(tokenFile!, "utf8").trim(),
    OPENGIT_CA: process.env.OPENGIT_GRPC_CA_FILE!, OPENGIT_CONFIG_DIR: path.join(temporary, "cli"),
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0",
  };
  const git = (args: string[], cwd = temporary) => promisify(execFile)("git", args, { cwd, env, timeout: 20000 });
  return { git, remote: `opengit://${env.OPENGIT_HOST}/alice/${name}` };
}

async function historyFixture(request: APIRequestContext, temporary: string, branch: string) {
  const name = unique();
  const created = await request.post("/api/repos", { headers: await csrf(request), data: { ...fields(name, false), branch } });
  expect(created.status(), await created.text()).toBe(201);
  const { git, remote } = gitFixture(temporary, name);
  await git(["init", "--template=", "-b", branch, "source"]);
  const source = path.join(temporary, "source");
  const run = (...args: string[]) => git(args, source);
  await run("config", "user.name", "History acceptance");
  await run("config", "user.email", "history@example.test");
  const write = (file: string, text: string | Buffer) => writeFile(path.join(source, file), text);
  const head = async () => (await run("rev-parse", "HEAD")).stdout.trim();
  async function commit(subject: string, ...extra: string[]) {
    await run("add", ".");
    await run("commit", "-m", subject, ...extra);
    return head();
  }
  return { run, remote, write, head, commit, base: `/alice/${name}` };
}

test("runs both saved repositories with an opaque cursor and opens a header code hit", async ({ browser }) => {
  test.setTimeout(60_000);
  const owner = await actor(browser, tokenFile!);
  const name = `scope-${crypto.randomUUID().slice(0, 12)}`;
  const repos = ["alice/web-p0", "alice/web-other"];
  const run = `/api/search/saved/${name}/run`;
  try {
    const saved = await owner.request.post("/api/search/saved", {
      headers: await csrf(owner.request),
      data: { name, resources: { query: "main branch content", kinds: ["code"], repos, path: "src/example.txt" } },
    });
    expect(saved.status(), await saved.text()).toBe(201);
    const first = await owner.request.post(run, { data: { limit: 1 } });
    expect(first.status(), await first.text()).toBe(200);
    const { data } = await first.json();
    expect(data.cursor).toMatch(/[^0-9]/);
    const next = await owner.request.post(run, { data: { limit: 1, cursor: data.cursor } });
    expect(next.status(), await next.text()).toBe(200);
    expect([data.results[0].repo, (await next.json()).data.results[0].repo].sort()).toEqual([...repos].sort());
    const page = await owner.newPage();
    await page.goto("/search");
    await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
    const hits = page.getByRole("region", { name: "Search results" });
    await expect(hits.getByRole("link")).toHaveCount(2);
    expect(new URL(page.url()).searchParams.getAll("repo").sort()).toEqual([...repos].sort());
    await page.reload();
    await expect(hits.getByRole("link")).toHaveCount(2);
    const bar = page.getByRole("search");
    await bar.getByRole("textbox").fill("main branch content");
    const source = bar.getByRole("group", { name: "Code", exact: true }).getByRole("link", { name: /alice\/web-p0\/src\/example.txt:1/ });
    await expect(source).toHaveAttribute("href", /example\.txt(?:\?ref=[0-9a-f]+)?#L1$/);
    await source.click();
    await expect(page.locator("#L1")).toContainText("main branch content");
  } finally {
    await owner.request.delete(`/api/search/saved/${name}`, { headers: await csrf(owner.request) });
    await owner.close();
  }
});

test("symbol search links stay pinned when the private branch advances", async ({ browser }) => {
  test.setTimeout(60_000);
  const owner = await actor(browser, tokenFile!);
  const outsider = await actor(browser, outsiderFile!);
  const temporary = await mkdtemp(path.join(tmpdir(), "opengit-symbols-"));
  try {
    const { run, remote, write, commit, base } = await historyFixture(owner.request, temporary, "main");
    const repo = base.slice(1);
    const file = "search API #1.rs";
    await write(file, "// declaration\npub fn lookup_name() {}\npub fn lookup_other() {}\n");
    const tip = await commit("Add symbol declarations");
    const oid = (await run("rev-parse", `HEAD:${file}`)).stdout.trim();
    await run("push", remote, "HEAD:refs/heads/main");
    const filters = new URLSearchParams({ repo, kind: "symbol", language: "rust", symbolKind: "function" });
    const response = await owner.request.get(`/api/search?${filters}&query=LOOK&limit=1`);
    expect(response.status(), await response.text()).toBe(200);
    const { data } = await response.json();
    const href = `${base}/tree/${encodeURIComponent(file)}?ref=${tip}#L2`;
    expect(data).toMatchObject({ truncated: true, partial: false, symbols: [{ name: "lookup_name", oid, href }] });
    const next = await owner.request.get(`/api/search?${filters}&query=LOOK&limit=1&cursor=${encodeURIComponent(data.cursor)}`);
    expect((await next.json()).data).toMatchObject({ symbols: [{ name: "lookup_other" }], truncated: false, cursor: "" });
    const privateSearch = await outsider.request.get("/api/search?kind=symbol&name=lookup_name");
    expect((await privateSearch.json()).data.symbols).toEqual([]);

    const page = await owner.newPage();
    await page.goto(`/search?${filters}&q=look&name=lookup_name`);
    const link = page.getByRole("region", { name: "Symbol search results" }).getByRole("link", { name: "lookup_name" });
    await expect(link).toHaveAttribute("href", href);
    await write(file, "pub fn replacement() {}\n");
    await commit("Move the branch after the search");
    await run("push", remote, "HEAD:refs/heads/main");
    await link.click();
    await expect(page.locator("#L2")).toContainText("pub fn lookup_name() {}");
    expect(new URL(page.url()).searchParams.get("ref")).toBe(tip);
    await page.reload();
    await expect(page.locator("#L2")).toContainText("pub fn lookup_name() {}");
    await page.goto(`${base}/commits?ref=${tip}&path=${encodeURIComponent(file)}`);
    await expect(page.getByRole("link", { name: "Add symbol declarations" })).toBeVisible();
  } finally {
    await owner.close();
    await outsider.close();
    await rm(temporary, { recursive: true, force: true });
  }
});

test("browses paginated private history, filters by file and opens root and ordinary diffs", async ({ browser }) => {
  test.setTimeout(60_000);
  const owner = await actor(browser, tokenFile!);
  const temporary = await mkdtemp(path.join(tmpdir(), "opengit-history-"));
  try {
    const branch = "docs/stable";
    const file = "release notes.txt";
    const { run, remote, write, commit, base } = await historyFixture(owner.request, temporary, branch);
    await write(file, "old release\n");
    await write("asset.bin", Buffer.from([0, 1, 2, 3]));
    const root = await commit("Create release notes");
    await run("branch", "original");
    for (let i = 1; i <= 29; i++) await run("commit", "--allow-empty", "-m", `Checkpoint ${i}`);
    await write(file, "new release <b>中文</b>\n");
    const tip = await commit("Update release notes", "--author=Git Alias <ALICE@EXAMPLE.TEST>", "-m", "Details in the second paragraph.");
    await run("push", remote, `HEAD:refs/heads/${branch}`);
    await run("push", remote, "original:refs/heads/original");

    const page = await owner.newPage();
    const link = (name: string) => page.getByRole("link", { name, exact: true });
    const changes = page.getByRole("region", { name: "Changes", exact: true });
    const heading = page.getByRole("heading", { level: 1 });
    await page.goto("/");
    const feed = page.getByRole("region", { name: "Recent activity" });
    const push = feed.getByRole("link").filter({ hasText: "Update release notes" });
    await expect(push).toContainText(branch);
    await expect(push).toContainText(tip.slice(0, 7));
    await expect(feed).not.toContainText("Details in the second paragraph.");
    await push.click();
    await expect(heading).toHaveText("Update release notes");
    await expect(link("@alice")).toHaveAttribute("href", "/alice");
    await expect(page.getByText("Git Alias", { exact: true })).toBeVisible();
    expect(new URL(page.url()).pathname).toBe(`${base}/commit/${tip}`);
    expect(new URL(page.url()).searchParams.get("ref")).toBe(branch);
    await page.goto(base);
    await link("Commit history").click();
    await expect(link("Update release notes")).toBeVisible();
    await expect(link("@alice")).toHaveAttribute("href", "/alice");
    await expect(link("Checkpoint 1")).toBeVisible();
    await expect(link("Create release notes")).toHaveCount(0);
    expect(new URL(page.url()).searchParams.get("ref")).toBe(branch);
    await link("Checkpoint 1").click();
    await expect(changes).toContainText("This commit contains no file changes.");
    await link("Commit history").click();
    await link("Older").click();
    await expect(link("Create release notes")).toBeVisible();
    await expect(link("@alice")).toHaveCount(0);
    await expect(link("Checkpoint 1")).toHaveCount(0);
    expect(new URL(page.url()).searchParams.get("ref")).toBe(branch);
    expect(new URL(page.url()).searchParams.get("page")).toBe("2");
    await link("Create release notes").click();
    await expect(heading).toHaveText("Create release notes");
    expect(new URL(page.url()).pathname).toBe(`${base}/commit/${root}`);
    await expect(changes).toContainText("old release");
    await expect(changes).toContainText("asset.bin");
    await expect(changes).toContainText("Binary file");

    await page.goto(`${base}/tree/${encodeURIComponent(file)}?ref=${encodeURIComponent(branch)}`);
    await link("Commit history").click();
    await expect(link("Create release notes")).toBeVisible();
    await expect(link("Update release notes")).toBeVisible();
    await expect(page.getByRole("link", { name: /^Checkpoint / })).toHaveCount(0);
    expect(new URL(page.url()).searchParams.get("path")).toBe(file);
    const clipboard = await captureClipboard(page);
    const row = page.getByRole("listitem").filter({ has: link("Update release notes") });
    await row.getByRole("button", { name: "Copy full SHA" }).click();
    await expect.poll(clipboard).toBe(tip);
    await link("Update release notes").click();
    await expect(heading).toHaveText("Update release notes");
    expect(new URL(page.url()).pathname).toBe(`${base}/commit/${tip}`);
    expect(new URL(page.url()).searchParams.get("path")).toBe(file);
    await expect(page.getByText("Details in the second paragraph.")).toBeVisible();
    await expect(changes).toContainText(file);
    await expect(changes).toContainText("new release <b>中文</b>");
    const changedRows = changes.locator("tr").filter({ hasText: /old release|new release/ });
    await expect(changedRows.locator("b")).toHaveCount(0);
    await page.getByRole("button", { name: "Split", exact: true }).click();
    await expect(changedRows).toHaveCount(1);
    await expect(changedRows).toContainText("old release");
    await expect(changedRows).toContainText("new release");
    await page.getByRole("button", { name: "Unified", exact: true }).click();
    await expect(changedRows).toHaveCount(2);
    await page.locator(`a[href^="${base}/commits"][href*="path="]`).click();
    await page.getByRole("button", { name: "Select branch" }).click();
    await page.getByRole("menuitem", { name: "original", exact: true }).click();
    await expect(page.getByRole("button", { name: "Select branch" })).toHaveText("original");
    await expect(link("Create release notes")).toBeVisible();
    await expect(link("Update release notes")).toHaveCount(0);
    expect(new URL(page.url()).searchParams.get("path")).toBe(file);

    await run("push", remote, "original:refs/tags/candidate");
    await link("Tags").click();
    await expect(page.getByRole("article")).toContainText(root);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByLabel("Target commit, branch or tag").fill(tip);
    await page.getByRole("button", { name: "Save tag" }).click();
    await expect(page.getByText("Tag updated.", { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("article")).toContainText(tip);
  } finally { await owner.close(); await rm(temporary, { recursive: true, force: true }); }
});

test("compares a merge against each direct parent and protects private commit reads", async ({ browser }) => {
  const owner = await actor(browser, tokenFile!);
  const outsider = await actor(browser, outsiderFile!);
  const temporary = await mkdtemp(path.join(tmpdir(), "opengit-merge-diff-"));
  try {
    const { run, remote, write, head, commit, base } = await historyFixture(owner.request, temporary, "main");
    await write("README.md", "# Base\n");
    const root = await commit("Create merge base");
    await run("checkout", "-b", "feature");
    await write("feature.txt", "content from feature\n");
    const feature = await commit("Write feature");
    await run("checkout", "main");
    await write("main.txt", "content from main\n");
    const main = await commit("Write main");
    await run("merge", "--no-ff", "-m", "Merge feature", "feature");
    const merge = await head();
    await run("push", remote, "HEAD:refs/heads/main");

    const api = `/api/repos${base}/code?revision=${merge}&action=`;
    const metadata = await owner.request.get(api + "commit");
    expect(metadata.status()).toBe(200);
    const bytes = Buffer.from((await metadata.json()).data.dataBase64, "base64");
    expect(JSON.parse(bytes.toString())).toMatchObject({
      oid: merge, parents: [main, feature], author: "History acceptance", summary: "Merge feature",
    });
    expect((await owner.request.get(`${api}commit-diff&base=${root}`)).status()).toBe(404);
    for (const invalid of ["commit&revision=main", "commit&path=file", "commit-diff&base=HEAD", "commit&action=log"]) {
      expect((await owner.request.get(api + invalid)).status()).toBe(400);
    }
    for (const action of ["log", "commit", "commit-diff"]) {
      expect((await outsider.request.get(api + action)).status()).toBe(404);
    }
    const page = await owner.newPage();
    await page.goto(`${base}/commits?ref=main`);
    await page.getByRole("link", { name: "Merge feature", exact: true }).click();
    const changes = page.getByRole("region", { name: "Changes", exact: true });
    await expect(changes).toContainText("content from feature");
    await expect(changes).not.toContainText("content from main");
    await page.locator(`a[href*="parent=${feature}"]`).click();
    await expect(changes).toContainText("content from main");
    await expect(changes).not.toContainText("content from feature");
    expect(new URL(page.url()).pathname).toBe(`${base}/commit/${merge}`);
    expect(new URL(page.url()).searchParams.get("parent")).toBe(feature);
  } finally { await owner.close(); await outsider.close(); await rm(temporary, { recursive: true, force: true }); }
});

test("renders moves, file modes and large patches without expanding thousands of rows", async ({ browser }) => {
  test.setTimeout(60_000);
  const owner = await actor(browser, tokenFile!);
  const temporary = await mkdtemp(path.join(tmpdir(), "opengit-patch-"));
  try {
    const { run, remote, write, commit, base } = await historyFixture(owner.request, temporary, "main");
    await write("before.txt", "a unique line\n");
    await write("run.sh", "#!/bin/sh\n");
    await commit("Initialize files");
    await run("mv", "before.txt", "说明 文件.txt");
    await run("update-index", "--chmod=+x", "run.sh");
    await run("commit", "-m", "Rename and make executable");
    await write("large.txt", "new line\n".repeat(4200));
    await commit("Add generated code");
    await run("push", remote, "HEAD:refs/heads/main");
    const page = await owner.newPage();
    await page.goto(`${base}/commits`);
    await page.getByRole("link", { name: "Rename and make executable" }).click();
    const changes = page.getByRole("region", { name: "Changes", exact: true });
    await expect(changes.getByRole("button", { name: /before\.txt.*说明 文件\.txt.*Renamed/ })).toBeVisible();
    await expect(changes).toContainText("100644 → 100755");
    await page.getByRole("link", { name: "Commit history" }).click();
    await page.getByRole("link", { name: "Add generated code" }).click();
    const panel = changes.getByRole("button", { name: /large\.txt/ });
    await expect(panel).toHaveAttribute("aria-expanded", "false");
    await panel.click();
    await expect(changes.locator("pre")).toContainText("+new line");
    await expect(changes.locator("tr")).toHaveCount(0);
  } finally { await owner.close(); await rm(temporary, { recursive: true, force: true }); }
});

// 读取有文字的节点，避免把容器默认色或具体高亮库的 CSS 类当作上色证据。
function textColors(locator: Locator) {
  return locator.evaluate(element => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const colors = new Set<string>();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.textContent?.trim()) colors.add(getComputedStyle(node.parentElement!).color);
    }
    return Array.from(colors);
  });
}

test("renders a private Markdown README and follows its branch and line into highlighted source", { tag: "@i18n" }, async ({ browser }) => {
  const context = await actor(browser, tokenFile!);
  const temporary = await mkdtemp(path.join(tmpdir(), "opengit-readme-"));
  try {
    const name = unique();
    const branch = "docs/stable";
    const created = await context.request.post("/api/repos", { headers: await csrf(context.request), data: { ...fields(name, false), branch } });
    expect(created.status(), await created.text()).toBe(201);
    const { git, remote } = gitFixture(temporary, name);
    await git(["init", "--template=", "-b", branch, "source"]);
    const source = path.join(temporary, "source");
    const lines = ["/* first", "second */", "pub fn demo() {", '\tprintln!("<ok> & 中文");', "}"];
    const plain = "<b>unchanged</b> & pub fn demo() {}";
    await writeFile(path.join(source, "demo file.rs"), lines.join("\r\n"));
    await writeFile(path.join(source, "plain.unknownext"), plain);
    await writeFile(path.join(source, "license.ts"), "export const check = true;");
    await writeFile(path.join(source, "LICENCE.txt"), "SPDX-License-Identifier: Apache-2.0");
    const png = await readFile("public/brand/opengit-logo.png");
    await writeFile(path.join(source, "logo.png"), png);
    await writeFile(path.join(source, "fake.png"), "<svg onload='alert(1)'/>");
    await writeFile(path.join(source, "readme.md"), [
      "# Developer guide", "", "| File |", "| --- |", "| [Rust example](./demo%20file.rs#L3) |", "",
      "```rust", 'let name = "OpenGit";', "```", "", "- [x] Source verified", "",
      '<p align="center"><img src="logo.png" width="96" alt="Private diagram" onload="document.documentElement.dataset.badReadme = 1"></p>', "",
      "See details[^a] and again[^a].", "", "[^a]: Example", "", "[unsafe](javascript:alert(1))", "", "<script>document.documentElement.dataset.badReadme = 'yes'</script>",
    ].join("\n"));
    await git(["add", "."], source);
    await git(["-c", "user.name=Web acceptance", "-c", "user.email=acceptance@example.test", "commit", "-m", "Add repository guide"], source);
    await git(["push", remote, `HEAD:refs/heads/${branch}`], source);
    const page = await context.newPage();
    const overview = `/alice/${name}`;
    await page.goto(overview);
    const sidebar = page.getByRole("complementary", { name: "Repository information" });
    await expect(sidebar).not.toContainText("license.ts");
    const license = sidebar.getByRole("link", { name: "LICENCE.txt" });
    await expect(license).toHaveAttribute("href", `${overview}/tree/LICENCE.txt?ref=${encodeURIComponent(branch)}`);
    await license.click();
    await expect(page.getByRole("region", { name: "Source of LICENCE.txt" })).toContainText("Apache-2.0");
    await page.getByRole("link", { name: "Overview", exact: true }).click();
    const article = page.getByRole("article").filter({ hasText: "Developer guide" });
    await expect(article.getByRole("heading", { name: "Developer guide" })).toBeVisible();
    await checkFootnotes(article, "en");
    await expect(article.getByRole("checkbox")).toBeDisabled();
    await expect(article.getByRole("checkbox")).toBeChecked();
    await expect(page.getByRole("region", { name: "Source preview" })).toHaveCount(0);
    const link = article.getByRole("table").getByRole("link", { name: "Rust example" });
    const tree = `${overview}/tree`;
    const target = `${tree}/demo%20file.rs?ref=${encodeURIComponent(branch)}#L3`;
    await expect(link).toHaveAttribute("href", target);
    await expect(article.locator('a[href^="javascript:" i], script, [onload]')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.dataset.badReadme)).toBeUndefined();
    const sample = article.locator("pre code");
    await expect(sample).toHaveText('let name = "OpenGit";');
    expect((await textColors(sample)).length).toBeGreaterThan(1);
    const image = article.getByRole("img", { name: "Private diagram" });
    await image.scrollIntoViewIfNeeded();
    await expect(image).toHaveCSS("width", "96px");
    await expect.poll(() => image.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    const imageUrl = new URL(await image.evaluate(node => (node as HTMLImageElement).currentSrc));
    expect(imageUrl.origin).toBe(new URL(page.url()).origin);
    const response = await context.request.get(imageUrl.href);
    expect(response.headers()["content-type"]).toBe("image/png");
    expect(response.headers()["cache-control"]).toContain("no-store");
    expect(response.headers()["x-content-type-options"]).toBe("nosniff");
    expect((await response.body()).equals(png)).toBe(true);
    const outsider = await actor(browser, outsiderFile!);
    try {
      expect((await outsider.request.get(imageUrl.href)).status()).toBe(404);
    } finally { await outsider.close(); }
    imageUrl.searchParams.set("path", "fake.png");
    expect((await context.request.get(imageUrl.href)).status()).toBe(404);
    await link.click();
    await expect(page).toHaveURL(target);
    const code = page.getByRole("region", { name: "Source preview" }).locator("pre code");
    await expect(code.locator("#L3")).toBeInViewport();
    expect(await code.locator('[id^="L"]').evaluateAll(nodes => nodes.map(node => node.textContent))).toEqual(lines);
    expect((await textColors(code.locator("#L3"))).length).toBeGreaterThan(1);
    const comment = await textColors(code.locator("#L1"));
    expect(await textColors(code.locator("#L2"))).toEqual(comment);
    expect(comment).not.toEqual(await textColors(code.locator("#L5")));
    await page.goto(`${tree}/plain.unknownext?ref=${encodeURIComponent(branch)}`);
    await expect(code.locator("#L1")).toHaveText(plain);
    expect(await textColors(code)).toHaveLength(1);
  } finally { await context.close(); await rm(temporary, { recursive: true, force: true }); }
});

test("pushes and clones a repository created through the real Web API", async ({ browser }) => {
  const context = await actor(browser, tokenFile!); const temporary = await mkdtemp(path.join(tmpdir(), "opengit-web-git-"));
  try {
    const name = unique();
    const created = await context.request.post("/api/repos", { headers: await csrf(context.request), data: fields(name) });
    expect(created.status()).toBe(201);
    const origin = process.env.OPENGIT_TEST_WEBHOOK_ORIGIN;
    const page = await context.newPage();
    const panel = page.getByRole("region", { name: "Webhooks" });
    if (origin) {
      const id = (await created.json()).data.repository.id;
      await page.goto(`/alice/${name}`);
      await page.getByRole("link", { name: "Repository settings", exact: true }).click();
      await page.getByRole("tab", { name: "Webhooks" }).click();
      await panel.getByRole("button", { name: "Add webhook" }).click();
      await expect(panel.getByLabel("push", { exact: true })).toBeChecked();
      await panel.getByLabel("Payload URL", { exact: true }).fill(`${origin}/hooks/${id}`);
      await panel.getByLabel("Signing secret", { exact: true }).fill(process.env.OPENGIT_TEST_WEBHOOK_SECRET!);
      await panel.getByRole("button", { name: "Create webhook" }).click();
      await expect(page.locator('[data-notify="success"]')).toHaveText("Webhook created.");
      await expect(panel.getByText("No deliveries recorded.")).toBeVisible();
    }
    const { git, remote } = gitFixture(temporary, name);
    await git(["clone", remote, "source"]);
    const source = path.join(temporary, "source"); await writeFile(path.join(source, "from-git.txt"), "Web-created repository accepts native Git push\n");
    await git(["add", "from-git.txt"], source); await git(["-c", "user.name=Web acceptance", "-c", "user.email=acceptance@example.test", "commit", "-m", "Verify native Git after Web create"], source); await git(["push", "origin", "HEAD:main"], source);
    if (origin) {
      const api = `/api/repos/alice/${name}/webhooks`;
      await expect.poll(async () => (await (await context.request.get(api)).json()).data.webhooks[0].deliveries[0]?.status, { timeout: 15000 }).toBe("success");
      await panel.getByRole("button", { name: "Refresh deliveries" }).click();
      await expect(panel.getByText("HTTP 204")).toBeVisible();
      await expect(panel.getByText("Success", { exact: true })).toBeVisible();
      await expect(panel.getByText(/^push #\d+$/)).toBeVisible();
      if (process.env.OPENGIT_TEST_WEBHOOK_REPORT) await panel.screenshot({ path: path.join(process.env.OPENGIT_TEST_WEBHOOK_REPORT, "webhook-delivery.png") });
    }
    await git(["clone", remote, "verification"]); expect(await readFile(path.join(temporary, "verification", "from-git.txt"), "utf8")).toBe("Web-created repository accepts native Git push\n");
    const code = await context.request.get(`/api/repos/alice/${name}/code?action=file&revision=main&path=from-git.txt`); expect(code.status()).toBe(200); expect(Buffer.from((await code.json()).data.dataBase64, "base64").toString()).toBe("Web-created repository accepts native Git push\n");
  } finally { await context.close(); await rm(temporary, { recursive: true, force: true }); }
});

test("manages webhook filters, activation and deletion in a compact Chinese view", async ({ browser }) => {
  const context = await browser.newContext({ baseURL: process.env.OPENGIT_TEST_URL, locale: "zh-CN", viewport: { width: 320, height: 700 }, ignoreHTTPSErrors: true });
  try {
    const request = context.request;
    const login = await request.post("/api/auth/session", { headers: await csrf(request), data: { token: readFileSync(tokenFile!, "utf8").trim() } });
    expect(login.status()).toBe(200);
    const name = unique();
    expect((await request.post("/api/repos", { headers: await csrf(request), data: fields(name) })).status()).toBe(201);
    const api = `/api/repos/alice/${name}/webhooks`;
    const page = await context.newPage();
    await page.goto(`/alice/${name}/settings`);
    const tabs = page.getByRole("tablist");
    await expect(tabs.getByRole("tab", { name: "常规" })).toHaveAttribute("aria-selected", "true");
    const webhooks = tabs.getByRole("tab", { name: "Webhooks" });
    await webhooks.click();
    await expect(page).toHaveURL(`/alice/${name}/settings?tab=webhooks`);
    const panel = page.getByRole("region", { name: "Webhooks" });
    await expect(panel).toBeVisible();
    const navigation = await tabs.boundingBox();
    const content = await panel.boundingBox();
    expect(navigation!.y + navigation!.height).toBeLessThanOrEqual(content!.y);
    if (process.env.OPENGIT_TEST_WEBHOOK_REPORT) {
      await expect(page.getByRole("navigation", { name: "仓库导航" })).toHaveAttribute("data-stream-status", "LIVE");
      await expect(panel).toHaveAttribute("aria-busy", "false");
      await page.screenshot({
        path: path.join(process.env.OPENGIT_TEST_WEBHOOK_REPORT, "repository-settings-mobile-zh.png"), fullPage: true,
      });
    }
    const click = (name: string) => panel.getByRole("button", { name, exact: true }).click();
    await click("添加 Webhook");
    const secret = crypto.randomUUID();
    const url = `https://ci.example.org/events/${name}`;
    await panel.getByLabel("接收地址", { exact: true }).fill(url);
    await panel.getByLabel("push", { exact: true }).uncheck();
    await panel.getByLabel("签名密钥", { exact: true }).fill(secret);
    await click("创建 Webhook");
    await expect(panel.getByRole("alert")).toContainText("请至少选择一个事件");
    await panel.getByLabel("issue.created", { exact: true }).check();
    await expect(panel.getByRole("alert")).toHaveCount(0);
    await panel.getByLabel("自定义事件", { exact: false }).fill("wiki.created");
    await panel.getByLabel("启用", { exact: true }).uncheck();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (process.env.OPENGIT_TEST_WEBHOOK_REPORT) await panel.screenshot({ path: path.join(process.env.OPENGIT_TEST_WEBHOOK_REPORT, "webhook-editor-zh.png"), mask: [panel.getByLabel("签名密钥", { exact: true })] });
    const creation = page.waitForResponse(response => response.url().endsWith(api) && response.request().method() === "POST");
    await click("创建 Webhook");
    const response = await creation;
    expect(response.status()).toBe(201);
    expect((await response.text()).includes(secret)).toBe(false);
    await expect(panel.getByText("已停用", { exact: true })).toBeVisible();
    await page.reload();
    await expect(webhooks).toHaveAttribute("aria-selected", "true");
    await expect(panel.getByText("wiki.created", { exact: true })).toBeVisible();
    await click("编辑");
    await expect(panel.getByLabel("签名密钥", { exact: true })).toHaveValue("");
    await panel.getByLabel("全部事件", { exact: true }).check();
    await expect(panel.getByLabel("push", { exact: true })).toBeDisabled();
    await click("保存 Webhook");
    await expect(panel.getByText("全部事件", { exact: true })).toBeVisible();
    await click("启用");
    await expect(panel.getByText("已启用", { exact: true })).toBeVisible();
    await click("停用");
    await expect(panel.getByText("已停用", { exact: true })).toBeVisible();
    const read = await request.get(api);
    expect((await read.text()).includes(secret)).toBe(false);
    expect((await read.json()).data.webhooks[0]).toMatchObject({ url, events: [], active: false, version: "4", deliveries: [] });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await click("删除");
    await click("确认删除");
    await expect(panel.getByText("尚未配置 Webhook。")).toBeVisible();
    expect((await (await request.get(api)).json()).data.webhooks).toEqual([]);
  } finally { await context.close(); }
});

test("protects webhook reads and writes from outsiders, stale versions and missing CSRF", async ({ browser }) => {
  const owner = await actor(browser, tokenFile!);
  const outsider = await actor(browser, outsiderFile!);
  try {
    const name = unique();
    const headers = await csrf(owner.request);
    expect((await owner.request.post("/api/repos", { headers, data: fields(name) })).status()).toBe(201);
    const api = `/api/repos/alice/${name}/webhooks`;
    const data = { url: "https://ci.example.org/events", events: ["push"], active: false, secret: crypto.randomUUID() };
    expect((await owner.request.post(api, { data })).status()).toBe(403);
    expect((await owner.request.post(api, { headers, data: { ...data, url: "https://127.0.0.1/private" } })).status()).toBe(400);
    expect((await owner.request.post(api, { headers, data: { ...data, repo: "alice/other" } })).status()).toBe(400);
    const response = await owner.request.post(api, { headers, data });
    expect(response.status()).toBe(201);
    const { id, version } = (await response.json()).data.webhook;
    expect((await outsider.request.get(api)).status()).toBe(404);
    expect((await outsider.request.delete(api, { headers: await csrf(outsider.request), data: { id, version } })).status()).toBe(404);
    expect((await owner.request.delete(api, { data: { id, version } })).status()).toBe(403);
    expect((await owner.request.patch(api, { headers, data: { ...data, id, version: "42" } })).status()).toBe(409);
    expect((await owner.request.delete(api, { headers, data: { id, version } })).status()).toBe(200);
    await setOutsiderRole(owner.request, name, "4");
    try {
      const page = await outsider.newPage();
      await page.goto(`/alice/${name}/settings?tab=webhooks`);
      await expect(page.getByRole("textbox", { name: "Description", exact: true })).toBeEditable();
      await expect(page.getByRole("tab", { name: "Webhooks" })).toHaveCount(0);
      await expect(page.getByRole("region", { name: "Webhooks" })).toHaveCount(0);
      await page.getByRole("tab", { name: "Access", exact: true }).click();
      await expect(page).toHaveURL(`/alice/${name}/settings?tab=access`);
      await expect(page.getByRole("region", { name: "Your effective access" }).getByText("maintain", { exact: true })).toBeVisible();
      await expect(page.getByRole("form", { name: "Manage collaborators" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Add rule" })).toHaveCount(0);
    } finally { await setOutsiderRole(owner.request, name, "0"); }
  } finally { await owner.close(); await outsider.close(); }
});
