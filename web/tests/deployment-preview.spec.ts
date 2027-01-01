/**
 * [INPUT]: 英文和简体中文的系统配置预览、桌面和两种手机视口。
 * [OUTPUT]: 核对部署页分组、生效时机、字段禁用、状态、窄屏布局和零写入。
 * [POS]: 仅在演示模式执行，真实读写由隔离实例测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";

for (const locale of ["en", "zh-CN"] as const) test.describe("Deployment preview " + locale, () => {
  test.use({ locale });
  test.skip(!!process.env.OPENGIT_TEST_URL, "Requires fixture mode.");

  test("separates immediate changes, restarts and read-only status", async ({ page }) => {
    const text = (en: string, zh: string) => locale === "en" ? en : zh;
    const errors: string[] = [];
    const requests: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (/MISSING_MESSAGE|INVALID_MESSAGE|hydration/i.test(message.text())) errors.push(message.text()); });
    page.on("request", request => {
      if (new URL(request.url()).pathname === "/api/admin/settings/deployment") requests.push(request.method());
    });
    await page.goto("/admin/settings");
    await page.getByRole("link", { name: text("Deployment", "部署配置"), exact: true }).click();
    await expect(page).toHaveURL("/admin/settings?section=deployment");
    const root = page.locator("#deployment-settings");
    await expect(root.getByText(text("Read-only preview", "只读预览"))).toBeVisible();
    await expect(root.getByRole("form")).toHaveCount(4);
    await expect(root.getByText(text("Applies on save", "保存后立即生效"))).toHaveCount(2);
    await expect(root.getByText(text("Requires a Core restart", "重启 Core 后生效"))).toBeVisible();
    await expect(root.getByText(text("Requires a Web restart", "重启 Web 后生效"))).toBeVisible();
    await expect(root.getByRole("spinbutton")).toHaveCount(4);
    await expect(root.getByRole("combobox", { name: text("TLS certificate profile", "TLS 证书组") })).toBeDisabled();
    await expect(root.getByRole("checkbox")).toHaveCount(2);
    await expect(root.getByRole("textbox")).toHaveCount(5);
    await expect(root.locator("#grpcPort-status")).toContainText("50051");
    await expect(root.locator("#webOrigin-status")).toContainText("https://git.example.org");
    await expect(root.locator("#webhookOrigins")).toHaveAttribute("placeholder", text("No additional destinations", "未添加额外地址"));
    await expect(root.getByRole("button", { name: text("Save changes", "保存更改") })).toHaveCount(4);
    await expect(root.locator("input:enabled, textarea:enabled, button:enabled")).toHaveCount(0);
    const status = root.getByRole("region", { name: text("Deployment status", "部署状态") });
    await expect(status.getByText(text("Read only", "只读"), { exact: true })).toBeVisible();
    await expect(status.locator("dd")).toHaveCount(7);
    await expect(status.locator("input, button, textarea")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(requests).toEqual([]);
    expect(errors).toEqual([]);
  });
});
