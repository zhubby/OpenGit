/**
 * [INPUT]: 首页新增和账户菜单、搜索框的交互就绪状态、鼠标与触屏操作以及键盘焦点。
 * [OUTPUT]: 验证搜索清空与跳转、新增、个人资料和星标仓库入口，菜单可关闭且在窄屏内完整显示。
 * [POS]: WebKit 桌面和触屏点击失焦回归，真实建仓表单由仓库 TLS 套件验证。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";

test.use({ browserName: "webkit" });

for (const [trigger, label, path] of [
  ["Create new", "New organization", "/orgs/new"],
  ["Create new", "New repository", "/repos/new"],
  ["alice account", "Stars", "/stars"],
  ["alice account", "Personal settings", "/account/preferences"],
]) {
  test("opens " + label + " from the home page", async ({ page, hasTouch }) => {
    await page.goto("/");
    const button = page.getByLabel(trigger, { exact: true });
    const item = (trigger === "Create new" ? page.getByRole("banner") : page).getByRole(
      trigger === "Create new" ? "link" : "menuitem",
      { name: label, exact: true },
    );
    if (hasTouch) await button.tap();
    else await button.click();
    await expect(item).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
    if (hasTouch) await item.tap();
    else await item.click();
    await expect(page).toHaveURL(path);
    // 演示模式没有写入权限，建仓页在真实实例中验证。
    if (path !== "/repos/new") {
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(path === "/orgs/new" ? "Create organization" : path === "/account/preferences" ? "Profile" : label);
    }
  });
}

test("dismisses on outside press, focus change and Escape", async ({ page }) => {
  await page.goto("/");
  const create = page.getByLabel("Create new", { exact: true });
  const account = page.getByLabel("alice account", { exact: true });
  const organization = page.getByRole("link", { name: "New organization" });
  const settings = page.getByRole("menuitem", { name: "Personal settings" });
  await create.click();
  await expect(organization).toBeVisible();
  await account.click();
  await expect(organization).toBeHidden();
  await expect(settings).toBeVisible();
  await page.getByRole("contentinfo").getByText(/^OpenGit /).click();
  await expect(settings).toBeHidden();
  await create.press("Enter");
  await organization.focus();
  await expect(organization).toBeVisible();
  await page.getByRole("textbox", { name: "Search OpenGit" }).focus();
  await expect(organization).toBeHidden();
  await account.press("Enter");
  await settings.press("Escape");
  await expect(settings).toBeHidden();
  await expect(account).toBeFocused();
});

test("clearing the expanded search keeps the field and its suggestions usable", async ({ page, hasTouch }) => {
  await page.goto("/");
  const form = page.getByRole("search");
  const input = form.getByRole("textbox");
  // WebKit 可能在 React 接管前填入首屏输入框，先确认聚焦已展开下拉。
  await expect.poll(async () => {
    await input.blur();
    await input.focus();
    return form.getAttribute("data-expanded");
  }).toBe("true");
  await input.fill("demo");
  const clear = form.getByRole("button", { name: "Clear search" });
  if (hasTouch) await clear.tap();
  else await clear.click();
  await expect(input).toHaveValue("");
  await expect(input).toBeFocused();
  await expect(form.locator('a[href="/repos"]')).toBeVisible();
  await input.fill("terminal-ui");
  const link = form.locator('a[href="/repos/alice/terminal-ui"]');
  if (hasTouch) await link.tap();
  else await link.click();
  await expect(page).toHaveURL("/repos/alice/terminal-ui");
});
