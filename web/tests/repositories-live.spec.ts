/**
 * [INPUT]: 临时真实 TLS OpenGit、本人和外人 Token 以及可丢弃实例。
 * [OUTPUT]: 从顶栏建仓、仓库导航同步状态、许可证与 README 跳转、源码高亮、仓库排序与星标写入反馈、空仓、设置切换与草稿、Webhook 管理与签名投递及权限验收。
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
    const page = await context.newPage();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(`/repos/alice/${name}/settings`);
    const tabs = page.getByRole("tablist");
    const general = tabs.getByRole("tab", { name: "General" });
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
    await expect(webhooks).toBeFocused();
    await expect(webhooks).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("region", { name: "Webhooks" })).toBeVisible();
    await expect(page.getByRole("tabpanel")).not.toHaveCSS("animation-name", "none");
    await expect(description).toBeHidden();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await webhooks.press("ArrowUp");
    await expect(general).toBeFocused();
    await expect(page.getByRole("tabpanel")).toHaveCSS("animation-name", "none");
    await expect(description).toHaveValue("Unsaved description");
    await page.goBack();
    await expect(webhooks).toHaveAttribute("aria-selected", "true");
    await page.goForward();
    await expect(description).toHaveValue("Unsaved description");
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
    await expect(page.getByRole("complementary", { name: "Repository information" })).toContainText(fields(name).description);
    await page.goto(`/repos/alice/${name}/settings`);
    await page.getByRole("textbox", { name: "Description", exact: true }).fill("Updated empty repository");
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
    await page.goto("/repos");
    const link = page.getByRole("link", { name: `Open repository ${repo}`, exact: true });
    await expect(link).toBeVisible();
    await expect(page.getByRole("button", { name: "Starred", exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Import repository", exact: true })).toHaveCount(0);
    await expect(page.locator("main select")).toHaveCount(0);
    const sort = page.getByRole("combobox", { name: "Sort repositories" });
    await sort.click();
    await expect(page.getByRole("option", { name: "Most stars" })).toHaveCount(0);
    await page.getByRole("option", { name: "Name A–Z" }).click();
    await expect(sort).toHaveText("Name A–Z");

    async function toggle(star: boolean) {
      await link.click();
      const button = page.getByRole("button", { name: star ? "Star" : "Starred", exact: true });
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
      await expect(page.getByRole("button", { name: star ? "Starred" : "Star", exact: true })).toHaveAttribute("aria-pressed", String(star));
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
    await expect(page).toHaveURL("/repos/new");
    await expect(page.getByRole("link", { name: "导入仓库", exact: true })).toHaveAttribute("href", "/repos/import");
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

test("renders a private Markdown README and follows its branch and line into highlighted source", async ({ browser }) => {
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
      "[unsafe](javascript:alert(1))", "", "<script>document.documentElement.dataset.badReadme = 'yes'</script>",
    ].join("\n"));
    await git(["add", "."], source);
    await git(["-c", "user.name=Web acceptance", "-c", "user.email=acceptance@example.test", "commit", "-m", "Add repository guide"], source);
    await git(["push", remote, `HEAD:refs/heads/${branch}`], source);

    const page = await context.newPage();
    const overview = `/repos/alice/${name}`;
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
      await page.goto(`/repos/alice/${name}`);
      await page.getByRole("link", { name: "Repository settings", exact: true }).click();
      await page.getByRole("tab", { name: "Webhooks" }).click();
      await panel.getByRole("button", { name: "Add webhook" }).click();
      await expect(panel.getByLabel("push", { exact: true })).toBeChecked();
      await panel.getByLabel("Payload URL", { exact: true }).fill(`${origin}/hooks/${id}`);
      await panel.getByLabel("Signing secret", { exact: true }).fill(process.env.OPENGIT_TEST_WEBHOOK_SECRET!);
      await panel.getByRole("button", { name: "Create webhook" }).click();
      await expect(panel.getByText("Webhook created.")).toBeVisible();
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
    await page.goto(`/repos/alice/${name}/settings`);
    const tabs = page.getByRole("tablist");
    await expect(tabs.getByRole("tab", { name: "常规" })).toHaveAttribute("aria-selected", "true");
    const webhooks = tabs.getByRole("tab", { name: "Webhooks" });
    await webhooks.click();
    await expect(page).toHaveURL(`/repos/alice/${name}/settings?tab=webhooks`);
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
      await page.goto(`/repos/alice/${name}/settings?tab=webhooks`);
      await expect(page.getByRole("textbox", { name: "Description", exact: true })).toBeEditable();
      await expect(page.getByRole("tab", { name: "Webhooks" })).toHaveCount(0);
      await expect(page.getByRole("region", { name: "Webhooks" })).toHaveCount(0);
    } finally { await setOutsiderRole(owner.request, name, "0"); }
  } finally { await owner.close(); await outsider.close(); }
});
