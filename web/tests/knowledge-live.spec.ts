/**
 * [INPUT]: 仅限可丢弃的 TLS 实例、仓库所有者和读者的短期登录文件。
 * [OUTPUT]: 双语 Wiki 脚注与历史恢复、慢查询期间的空态、讨论版本、检索、行内回复、读者权限和窄屏验收。
 * [POS]: 真实 Web 和 Core 协作测试，不向非测试环境提交内容。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { checkFootnotes } from "./helpers/footnotes";
import { readFileSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const repo = process.env.OPENGIT_TEST_REPO;
const owner = process.env.OPENGIT_TEST_TOKEN_FILE;
const reader = process.env.OPENGIT_TEST_READER_TOKEN_FILE;
const enabled = !!(process.env.OPENGIT_TEST_URL && repo && owner && reader && process.env.OPENGIT_TEST_ALLOW_WRITES === "1");
if (!enabled && process.env.OPENGIT_TEST_REQUIRE_LIVE === "1") throw new Error("Missing disposable Wiki and Forum environment.");
test.skip(!enabled, "Requires a disposable OpenGit instance.");
test.use({ ignoreHTTPSErrors: true });

async function post(request: APIRequestContext, path: string, data: object) {
  const csrf = await request.get("/api/auth/csrf");
  expect(csrf.status()).toBe(200);
  const headers = { origin: new URL(csrf.url()).origin, "x-csrf-token": (await csrf.json()).data.token };
  const response = await request.post(path, { headers, data });
  expect(response.ok(), path).toBeTruthy();
  return (await response.json()).data;
}

async function login(page: Page, file: string) {
  await post(page.request, "/api/auth/session", { token: readFileSync(file, "utf8").trim() });
}

function button(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true });
}

async function fits(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

test.describe("Wiki", () => {
  test.use({ locale: "zh-CN" });
  test("previews Markdown, edits, deletes, rediscovers and restores a nested page", { tag: "@i18n" }, async ({ page }) => {
    await login(page, owner!);
    const title = "本地开发指南";
    const path = "开发指南/环境 " + crypto.randomUUID().slice(0, 8);
    const body = "## 准备工作\n\n运行 **cargo test**。\n\n```sh\ncargo test --workspace\n```\n\n参考[^a]，再次参考[^a]。\n\n[^a]: 示例脚注";
    await page.goto(`/${repo}/wiki`);
    const search = page.getByRole("searchbox", { name: "搜索标题、路径或正文" });
    const empty = page.getByText("没有符合条件的结果", { exact: true });
    await search.fill(crypto.randomUUID());
    await search.press("Enter");
    await expect(empty).toBeVisible();
    // 上一次查询没有结果时，下一次请求完成前不能提前提供无效的清除按钮。
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const key = crypto.randomUUID();
    await page.route(url => url.pathname === `/api/repos/${repo}/wiki` && url.searchParams.get("q") === key,
      async route => { await gate; await route.continue(); }, { times: 1 });
    await search.fill(key);
    await search.press("Enter");
    try {
      await expect(page.getByRole("region", { name: "页面目录" })).toHaveAttribute("aria-busy", "true");
      await expect(empty).toBeHidden();
      await expect(button(page, "清除筛选")).toBeHidden();
    } finally { release(); }
    await expect(empty).toBeVisible();
    await button(page, "清除筛选").click();
    await expect(search).toHaveValue("");
    await button(page, "新建页面").click();
    await page.getByLabel("页面路径").fill(path);
    await page.getByLabel("页面标题").fill(title);
    await page.getByRole("textbox", { name: "页面正文" }).fill(body);
    await button(page, "预览").click();
    await expect(page.locator("main strong").filter({ hasText: "cargo test" })).toBeVisible();
    await checkFootnotes(page.getByRole("main"), "zh-CN");
    await button(page, "Markdown").click();
    await expect(page.getByRole("textbox", { name: "页面正文" })).toHaveValue(body);
    await button(page, "创建页面").click();
    await expect(page.locator("h1")).toHaveText(title);
    expect(decodeURIComponent(new URL(page.url()).pathname)).toBe(`/${repo}/wiki/${path}`);
    await checkFootnotes(page.getByRole("article"), "zh-CN");
    await button(page, "编辑页面").click();
    await page.getByRole("textbox", { name: "页面正文" }).fill("第二版");
    await button(page, "保存修改").click();
    await expect(page.getByRole("article")).toContainText("第二版");
    await page.setViewportSize({ width: 320, height: 680 });
    await button(page, "删除页面").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(page.getByRole("article")).toContainText("第二版");
    await button(page, "删除页面").click();
    await dialog.getByRole("button", { name: "删除页面" }).click();
    await expect(page.getByRole("article")).toContainText("此页面已删除");
    await page.getByRole("link", { name: "全部页面" }).click();
    await expect(page.getByRole("link", { name: new RegExp(path) })).toHaveCount(0);
    await page.getByRole("checkbox", { name: "包含已删除的页面" }).check();
    await page.getByRole("link", { name: new RegExp(path) }).click();
    await page.getByRole("button", { name: /版本 1.*创建/ }).click();
    await expect(page.locator("article strong")).toHaveText("cargo test");
    await fits(page);
    await button(page, "恢复此版本").click();
    await dialog.getByRole("button", { name: "恢复此版本" }).click();
    await expect(page.getByRole("article")).toContainText("版本 4");
    await page.reload();
    await expect(page.locator("article strong")).toHaveText("cargo test");
    await expect(page.getByRole("complementary", { name: "版本历史" })).toContainText("恢复自版本 1");
    await fits(page);
    await page.getByRole("link", { name: "全部页面" }).click();
    await button(page, "新建页面").click();
    await page.getByLabel("页面路径").fill(path);
    await page.getByLabel("页面标题").fill(title);
    const draft = page.getByRole("textbox", { name: "页面正文" });
    await draft.fill("尚未保存的草稿");
    await button(page, "创建页面").click();
    await expect(page.getByRole("alert").filter({ hasText: "此路径已被占用" })).toBeVisible();
    await expect(draft).toHaveValue("尚未保存的草稿");
    await fits(page);
  });
});

test("edits a topic and consecutive replies before closing, filtering and reopening", { tag: "@i18n" }, async ({ page }) => {
  await login(page, owner!);
  const title = "How should we ship the next release?";
  const key = "release-" + crypto.randomUUID().slice(0, 8);
  await post(page.request, `/api/repos/${repo}/forum`, { type: "category", name: key });
  await page.goto(`/${repo}/forum`);
  await button(page, "New topic").click();
  await page.getByRole("combobox", { name: "Category" }).click();
  await page.getByRole("option", { name: key }).click();
  await page.getByLabel("Topic title").fill(title);
  await page.getByLabel("Description", { exact: true }).fill("Please review the release checklist.");
  await button(page, "Post topic").click();
  await expect(page.locator("h1")).toHaveText(title);
  await button(page, "Edit topic").click();
  await page.getByLabel("Topic title").fill(title + " (updated)");
  await button(page, "Save changes").click();
  await expect(page.locator("h1")).toHaveText(title + " (updated)");
  await page.getByRole("textbox", { name: "Write a reply" }).fill("Initial reply");
  await button(page, "Post reply").click();
  await button(page, "Edit").click();
  await page.getByLabel("Reply content").fill("Check the migration guide.\nRun a clean install.");
  await button(page, "Save changes").click();
  await expect(page.getByText("Check the migration guide.", { exact: false })).toBeVisible();
  await button(page, "Reply").click();
  await expect(page.getByText(/Replying to alice/)).toBeVisible();
  await page.getByRole("textbox", { name: "Write a reply" }).fill("Confirmed");
  await button(page, "Post reply").click();
  await expect(page.getByText("Confirmed")).toBeVisible();
  await button(page, "Delete").click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete reply" }).click();
  await expect(page.getByText("Confirmed")).toHaveCount(0);
  await button(page, "Close topic").click();
  await expect(button(page, "Reopen topic")).toBeVisible();
  await expect(button(page, "Post reply")).toHaveCount(0);
  await expect(button(page, "Edit")).toHaveCount(0);
  await page.getByRole("link", { name: "All topics" }).click();
  await page.getByRole("searchbox", { name: "Search topics and replies" }).fill("migration guide");
  await button(page, "Open").click();
  await expect(page.getByText("No matches found")).toBeVisible();
  await button(page, "Closed").click();
  await page.getByRole("combobox", { name: "Category" }).click();
  await page.getByRole("option", { name: key }).click();
  await page.getByRole("link", { name: /How should we ship/ }).click();
  await button(page, "Reopen topic").click();
  await expect(button(page, "Post reply")).toBeVisible();
  await page.reload();
  await expect(button(page, "Close topic")).toBeVisible();
});

test("allows a reader to reply but keeps Wiki and other authors' topic controls read-only", { tag: "@i18n" }, async ({ page, browser }) => {
  await login(page, owner!);
  const endpoint = `/api/repos/${repo}`;
  const path = "Home-" + crypto.randomUUID().slice(0, 8);
  await post(page.request, endpoint + "/wiki", { path, title: "Home", body: "How to get started" });
  const { topic } = await post(page.request, endpoint + "/forum", {
    type: "topic", category: "general", title: "如何准备首次发布？", body: "请核对构建与测试结果。",
  });
  const context = await browser.newContext({ baseURL: process.env.OPENGIT_TEST_URL, locale: "zh-CN",
    ignoreHTTPSErrors: true, viewport: { width: 320, height: 680 } });
  try {
    const other = await context.newPage();
    await login(other, reader!);
    await other.goto(`/${repo}/wiki`);
    await expect(button(other, "新建页面")).toHaveCount(0);
    await other.getByRole("searchbox", { name: "搜索标题、路径或正文" }).fill("get started");
    await button(other, "搜索").click();
    await other.getByRole("link", { name: new RegExp(path) }).click();
    await expect(other.locator("h1")).toHaveText("Home");
    await expect(button(other, "编辑页面")).toHaveCount(0);
    await other.goto(`/${repo}/forum/${topic.id}`);
    await expect(other.locator("h1")).toHaveText(topic.title);
    await expect(button(other, "编辑主题")).toHaveCount(0);
    await expect(button(other, "关闭讨论")).toHaveCount(0);
    await other.getByRole("textbox", { name: "撰写回复" }).fill("已通过验收。");
    await button(other, "发表回复").click();
    await expect(other.getByText("已通过验收。")).toBeVisible();
    await expect(button(other, "编辑")).toBeVisible();
    await fits(other);
  } finally { await context.close(); }
});
