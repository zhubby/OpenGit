/**
 * [INPUT]: 双语演示仓库、默认分支和包含斜杠的分支、三种视口。
 * [OUTPUT]: 提交作者账号与原始署名、历史和详情短路由、路径筛选、复制、父提交、文件过滤与两种差异布局的浏览器断言。
 * [POS]: 前端交互回归，真实分页与合并在 repositories-live 中验收。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { captureClipboard } from "./helpers/clipboard";
import { projectCode } from "../lib/opengit/contracts";

test.skip(Boolean(process.env.OPENGIT_TEST_URL), "Uses the local demo repositories.");
const base = "/alice/demo";
const activity = "crates/core/src/activity.rs";

test("projects only valid commit and account pairs", () => {
  const oid = "a".repeat(40);
  const data = Buffer.from("unchanged log\n");
  const projected = projectCode({ data, oid, authorLogins: {
    [oid]: "search", ["b".repeat(40)]: "bad/path", ["c".repeat(40)]: "user@example.test",
    ["d".repeat(40)]: { login: "alice" }, bad: "alice",
  } });
  expect(projected).toEqual({ dataBase64: data.toString("base64"), truncated: false, oid, authorLogins: { [oid]: "search" } });
  expect(projectCode({ data, oid })).not.toHaveProperty("authorLogins");
});

test("links only matched authors and keeps the original Git signature", async ({ page }) => {
  await page.goto(base + "/tree");
  const author = page.getByRole("link", { name: "@mika", exact: true });
  await expect(author).toHaveAttribute("href", "/mika");
  await page.getByRole("link", { name: "Commit history" }).click();
  await expect(author).toHaveAttribute("href", "/mika");
  const root = page.getByRole("listitem").filter({ hasText: "Initialize repository" });
  await expect(root.getByText("alice", { exact: true })).toBeVisible();
  await expect(root.locator('a[href="/alice"]')).toHaveCount(0);
  await page.getByRole("link", { name: "Filter events by cursor" }).click();
  await expect(page.getByText("Mika Ito", { exact: true })).toBeVisible();
  await author.click();
  await expect(page).toHaveURL("/mika");
  await expect(page.getByRole("heading", { name: "Mika Ito", exact: true })).toBeVisible();
});

test("follows a file across branches, compares it and returns to the same history", async ({ page }) => {
  await page.goto(base + "/tree/" + activity);
  const history = page.getByRole("link", { name: "Commit history" });
  await history.click();
  await expect(page.getByLabel("Filter by path")).toHaveValue(activity);
  await page.getByRole("button", { name: "Select branch" }).click();
  await page.getByRole("menuitem", { name: "fix/stream-retry" }).click();
  const subject = page.getByRole("link", { name: "Resume from confirmed event" });
  await expect(subject).toBeVisible();
  const clipboard = await captureClipboard(page);
  await page.getByRole("button", { name: "Copy full SHA" }).first().click();
  await expect.poll(clipboard).toMatch(/^[0-9a-f]{40}$/);
  const oid = await clipboard();
  await subject.click();
  await expect(page.locator("h1")).toHaveText("Resume from confirmed event");
  expect(new URL(page.url()).pathname).toBe(base + "/commit/" + oid);
  const changes = page.getByRole("region", { name: "Changes" });
  await expect(changes).toContainText("cursor: Cursor");
  const filter = changes.getByLabel("Filter changed files");
  await filter.fill("ACTIVITY");
  await expect(changes.getByRole("button", { name: /README/ })).toHaveCount(0);
  const panel = changes.getByRole("button", { name: /activity\.rs/ });
  await panel.click();
  await expect(changes.locator("table")).toHaveCount(0);
  await panel.click();
  await expect(changes.getByRole("table")).toBeVisible();
  await changes.getByRole("button", { name: "Split" }).click();
  const first = changes.locator("tr").filter({ hasText: "Stream events after" });
  await expect(first).toContainText("Resume from the last confirmed event");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await changes.getByRole("button", { name: "Unified" }).click();
  await expect(first).not.toContainText("Resume from the last confirmed event");
  await filter.fill("not-present");
  await expect(changes.getByText("No matching files.")).toBeVisible();
  await filter.clear();
  await expect(changes.getByRole("table")).toHaveCount(2);
  await history.click();
  await expect(subject).toBeVisible();
  await expect(page.getByLabel("Filter by path")).toHaveValue(activity);
  expect(new URL(page.url()).searchParams.get("ref")).toBe("fix/stream-retry");
});

test("opens a parent, scopes by folder and ignores missing files", async ({ page }) => {
  await page.goto(base);
  await page.getByRole("link", { name: "Commit history" }).click();
  const filter = page.getByLabel("Filter by path");
  await filter.fill("docs");
  await filter.press("Enter");
  await expect(filter).toHaveValue("docs");
  await expect(page.getByRole("link", { name: "Filter events by cursor" })).toHaveCount(0);
  await filter.fill("missing.txt");
  await filter.press("Enter");
  await expect(page.getByText(/No commits for this path/)).toBeVisible();
  await page.getByRole("link", { name: "All commits" }).click();
  await page.getByRole("link", { name: "Filter events by cursor" }).click();
  await page.getByRole("link", { name: "a712e19" }).click();
  await expect(page.locator("h1")).toHaveText("Initialize repository");
  await expect(page.getByText("Initial commit", { exact: true })).toBeVisible();
  const url = new URL(page.url());
  for (const path of [url.pathname.replace("demo", "terminal-ui"), url.pathname + "?parent=" + "1".repeat(40),
    base + "/commit/HEAD", base + "/commits?page=-1", base + "/commits?path=..%2Fsecret"]) {
    expect((await page.goto(path))?.status(), path).toBe(404);
  }
});

test.describe("Chinese history", () => {
  test.use({ locale: "zh-CN" });
  test("keeps commit messages and code intact", async ({ page }) => {
    await page.goto(base + "/tree/crates");
    await page.getByRole("link", { name: "提交历史" }).click();
    await expect(page.getByLabel("按路径筛选")).toHaveValue("crates");
    await page.getByRole("link", { name: "Filter events by cursor" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Filter events by cursor");
    await page.getByRole("button", { name: "并排" }).click();
    await expect(page.getByRole("region", { name: "变更" })).toContainText("last_id: u64");
    await expect(page.getByRole("button", { name: "并排" })).toHaveAttribute("aria-pressed", "true");
  });
});
