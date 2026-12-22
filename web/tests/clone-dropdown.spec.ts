/**
 * [INPUT]: 演示仓库、WebKit、模拟的剪贴板权限和部署方提供的 Git 入口。
 * [OUTPUT]: 双语操作、复制内容、权限拒绝后的选区、键盘与触屏关闭、地址生成与错误配置隔离。
 * [POS]: 代码页克隆面板回归，真实克隆和归档另由隔离 TLS 套件验证。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { expect, test } from "@playwright/test";
import { cloneUrls } from "../lib/opengit/clone-urls";
import { captureClipboard } from "./helpers/clipboard";

test.use({ browserName: "webkit" });

const tree = "/repos/alice/demo/tree";
const addresses = {
  HTTPS: /^https:\/\/[^/@?#\s]+\/alice\/demo\.git$/,
  SSH: /^ssh:\/\/git@[^/@?#\s]+\/alice\/demo\.git$/,
};

test("uses public Git origins independently of the web, API and gRPC endpoints", () => {
  expect(cloneUrls("alice", "demo", { NODE_ENV: "test", WEB_ORIGIN: "http://127.0.0.1:3110" })).toEqual({
    http: "https://127.0.0.1:8443/alice/demo.git",
    ssh: "ssh://git@127.0.0.1:2222/alice/demo.git",
  });
  const env = {
    NODE_ENV: "test" as const,
    WEB_ORIGIN: "https://[::1]:9451",
    OPENGIT_WEB_API_ORIGIN: "http://api.internal:3000",
    OPENGIT_GRPC_TARGET: "server.internal:50051",
    OPENGIT_HTTPS_PORT: "30443",
    OPENGIT_SSH_PORT: "30222",
  };
  expect(cloneUrls("org", "repo", env)).toEqual({
    http: "https://[::1]:30443/org/repo.git",
    ssh: "ssh://git@[::1]:30222/org/repo.git",
  });
  expect(cloneUrls("org", "repo", {
    ...env, OPENGIT_GIT_HTTP_ORIGIN: "http://git.example.test:8080/", OPENGIT_GIT_SSH_ORIGIN: "ssh://ssh.example.test",
  })).toEqual({ http: "http://git.example.test:8080/org/repo.git", ssh: "ssh://git@ssh.example.test/org/repo.git" });
  for (const value of ["https://user:password@git.test", "ssh://git.test", "https://git.test/path", "https://git.test/?token=x"]) {
    expect(cloneUrls("org", "repo", { ...env, OPENGIT_GIT_HTTP_ORIGIN: value })).toEqual({
      http: null, ssh: "ssh://git@[::1]:30222/org/repo.git",
    });
  }
  expect(cloneUrls("org", "repo", { ...env, OPENGIT_GIT_SSH_ORIGIN: "ssh://user@git.test" })).toEqual({
    http: "https://[::1]:30443/org/repo.git", ssh: null,
  });
});

for (const locale of ["en", "zh-CN"]) {
  test.describe(locale, () => {
    const zh = locale === "zh-CN";
    test.use({ locale });

    test("copies only the repository URLs, including from a nested file on a different branch", async ({ page, hasTouch }, info) => {
      await page.goto(zh ? tree + "/crates/core/src/activity.rs?ref=fix%2Fstream-retry" : tree);
      const copied = await captureClipboard(page);
      const trigger = page.getByRole("button", { name: zh ? "克隆" : "Clone", exact: true });
      const panel = page.getByRole("region", { name: zh ? "克隆仓库" : "Clone repository" });
      if (hasTouch) await trigger.tap();
      else await trigger.click();
      await expect(trigger).toHaveAttribute("aria-expanded", "true");
      await expect(panel.getByRole("button", { name: zh ? "下载归档" : "Download archive" })).toBeDisabled();
      await page.evaluate(() => document.fonts.ready);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await expect(panel).toBeInViewport({ ratio: 1 });
      await info.attach("clone", { body: await page.screenshot(), contentType: "image/png" });
      for (const [protocol, pattern] of Object.entries(addresses)) {
        const name = zh ? protocol + " 克隆地址" : protocol + " clone URL";
        const input = panel.getByRole("textbox", { name });
        const address = await input.inputValue();
        expect(address).toMatch(pattern);
        expect(await input.evaluate(node => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight)).toBe(true);
        const copy = panel.getByRole("button", { name: (zh ? "复制 " : "Copy ") + name });
        if (hasTouch) await copy.tap();
        else await copy.click();
        expect(await copied()).toBe(address);
        await expect(panel.getByRole("status").filter({ hasText: zh ? "地址已复制" : "Address copied" })).toHaveCount(1);
      }
      await page.getByRole("contentinfo").getByText(/^OpenGit /).click();
      await expect(panel).toBeHidden();
    });
  });
}

test("selects the full URL on clipboard denial or absence and dismisses by keyboard", async ({ page }) => {
  await page.goto(tree);
  const trigger = page.getByRole("button", { name: "Clone", exact: true });
  const panel = page.getByRole("region", { name: "Clone repository" });
  await trigger.press("ArrowDown");
  await expect(panel.getByRole("textbox", { name: "HTTPS clone URL" })).toBeFocused();
  for (const protocol of Object.keys(addresses)) {
    await page.evaluate(available => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true, value: available ? { writeText: async () => { throw new DOMException("Denied", "NotAllowedError"); } } : undefined,
      });
    }, protocol === "HTTPS");
    const input = panel.getByRole("textbox", { name: protocol + " clone URL" });
    await panel.getByRole("button", { name: "Copy " + protocol + " clone URL" }).click();
    await expect(input).toBeFocused();
    expect(await input.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd])).toEqual([0, (await input.inputValue()).length]);
    await expect(panel.getByText("URL selected. Copy it manually.")).toHaveCount(1);
  }
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.press("Enter");
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "Copy SSH clone URL" }).press("Tab");
  // WebKit 默认跳过普通链接，可能先把焦点交给浏览器，下一次 Tab 才回到页内搜索框。
  if (!await page.evaluate(() => document.hasFocus())) await page.keyboard.press("Tab");
  await expect(panel).toBeHidden();
});
