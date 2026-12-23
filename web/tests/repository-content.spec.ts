/**
 * [INPUT]: 生产版演示仓库、桌面与触屏 Chromium。
 * [OUTPUT]: Markdown 语义、锚点和相对链接、源码按行选择、语法色与窄屏布局断言。
 * [POS]: 仓库概览和代码树的浏览器回归，私有图片权限另由真实 TLS 套件验收。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { expect, test, type Locator } from "@playwright/test";
import { findTreeNode, getRepoTree } from "../lib/tree";

async function expectHighlighted(code: Locator) {
  await expect.poll(() => code.evaluate(element => {
    const colors = new Set([...element.querySelectorAll("span")]
      .filter(span => span.childElementCount === 0 && span.textContent?.trim())
      .map(span => getComputedStyle(span).color));
    return colors.size;
  })).toBeGreaterThan(1);
}

test("renders GFM, links to a heading and opens TSX on the default branch", async ({ page }, info) => {
  const base = "/repos/alice/terminal-ui";
  await page.goto(base);
  const article = page.getByRole("article");
  await expect(page.getByRole("button", { name: "Copy link", exact: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Repository activity" })).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: "Repository information" })).toContainText("About");
  await expect(page.getByRole("complementary", { name: "Repository information" })).toContainText("Releases");
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(article.getByRole("heading", { name: "terminal-ui", level: 2 })).toBeVisible();
  await expect(article.locator("strong")).toHaveText("React components");
  await expect(article.getByRole("table").locator("td code").last()).toHaveText('<main data-mode="pixel" />');
  const sample = article.locator("pre code");
  await expect(sample).toContainText("return <Terminal />;");
  await expectHighlighted(sample);
  await expect(article.locator('pre [id^="L"]')).toHaveCount(0);
  await expect(page.locator("#L2")).toHaveCount(1);
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await info.attach("readme", { body: await article.screenshot(), contentType: "image/png" });

  await article.getByRole("link", { name: "Usage" }).click();
  await expect(article.getByRole("heading", { name: "Usage" })).toHaveJSProperty("id", new URL(page.url()).hash.slice(1));
  await article.getByRole("link", { name: "Component source" }).click();
  await expect(page).toHaveURL(base + "/tree/src/components/terminal.tsx?ref=trunk");
  const code = page.locator("pre code");
  await expectHighlighted(code);
  await expect(code.locator("#L2")).toHaveText('return <main data-mode="pixel" />;');
  await expect(code.locator("main")).toHaveCount(0);
});

test("follows a README line link and preserves the selectable source across branch changes", async ({ page }, info) => {
  await page.goto("/repos/alice/demo");
  await page.getByRole("article").getByRole("link", { name: "Rust event stream" }).click();
  await expect(page).toHaveURL("/repos/alice/demo/tree/crates/core/src/activity.rs?ref=main#L2");
  const source = page.getByRole("region", { name: "Source preview" });
  const code = source.locator("pre code");
  await expect(code.locator("#L2")).toBeInViewport();
  const tree = getRepoTree("alice", "demo")!;
  for (const ref of ["main", "fix/stream-retry"]) {
    if (ref !== "main") {
      await page.getByRole("button", { name: "Select branch" }).click();
      await page.getByRole("menuitem", { name: ref, exact: true }).click();
    }
    const file = findTreeNode(tree.roots[ref], tree.previewPath);
    if (file?.kind !== "file") throw Error("Missing fixture");
    await expect(source).toContainText(file.oid);
    await expectHighlighted(code);
    await expect(code.locator('[id^="L"]')).toHaveCount(file.lines.length);
    const selected = await code.evaluate(element => {
      const selection = getSelection()!;
      selection.selectAllChildren(element);
      const value = selection.toString();
      selection.removeAllRanges();
      return value;
    });
    expect(selected).toBe(file.lines.join("\n"));
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await info.attach("source", { body: await source.screenshot(), contentType: "image/png" });
});
