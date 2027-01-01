/**
 * [INPUT]: 双语运维演示页、三种视口和只读样例。
 * [OUTPUT]: 所有运维写入口的弹窗、草稿隔离、范围校验、任务状态与只读边界回归。
 * [POS]: 验证预览不发送请求，真实管理员写入另由 admin-live 验收。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";

for (const locale of ["en", "zh-CN"] as const) test.describe("Operations " + locale, () => {
  test.use({ locale });
  test.skip(!!process.env.OPENGIT_TEST_URL, "Only the local operations preview uses fixture tasks.");

  test("opens localized dialogs with independent scope and prevents preview writes", async ({ page }) => {
    const text = (en: string, zh: string) => locale === "en" ? en : zh;
    const writes: string[] = [];
    const errors: string[] = [];
    page.on("request", request => {
      if (request.method() === "POST" && new URL(request.url()).pathname.startsWith("/api/admin/")) writes.push(request.url());
    });
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (/MISSING_MESSAGE|INVALID_MESSAGE|hydration/i.test(message.text())) errors.push(message.text()); });
    await page.goto("/admin/operations");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(text("Operations", "运维"));
    await expect(page.locator("main input, main textarea, main pre")).toHaveCount(0);
    const tasks = page.getByRole("region", { name: text("Platform tasks", "平台任务") });
    await expect(tasks.getByRole("listitem")).toHaveCount(3);
    await expect(tasks).toContainText(text("Running", "运行中"));
    await expect(tasks).toContainText(text("Failed", "失败"));
    await expect(tasks).toContainText(text("Completed", "已完成"));
    await expect(tasks).toContainText(text("1 attempt", "已尝试 1 次"));
    await expect(tasks).toContainText(text("5 attempts", "已尝试 5 次"));
    if (locale === "en") await expect(tasks).not.toContainText("1 attempts");
    await expect(tasks).not.toContainText("repository.import");
    const dialog = page.getByRole("dialog");
    const button = (name: string) => dialog.getByRole("button", { name, exact: true });
    const next = button(text("Next", "下一步"));
    const repo = dialog.getByLabel(text("Repository", "仓库"), { exact: true });
    const all = dialog.getByLabel(text("All repositories", "全部仓库"));
    async function open(name: string) {
      await page.getByRole("button", { name, exact: true }).click();
      await expect(dialog).toBeVisible();
      expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
    async function close() {
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    }

    await open(text("Rebuild index", "重建索引"));
    await expect(all).not.toBeChecked();
    await next.click();
    await expect(dialog.getByRole("alert")).toContainText(text("owner/name", "所有者/仓库名"));
    await repo.fill("Alice/Demo");
    await next.click();
    await expect(dialog).toContainText("alice/demo");
    await expect(button(text("Confirm rebuild", "确认重建"))).toBeDisabled();
    await button(text("Back", "返回修改")).click();
    await expect(repo).toHaveValue("alice/demo");
    await close();
    await expect(page.getByRole("button", { name: text("Rebuild index", "重建索引") })).toBeFocused();

    await open(text("Run maintenance", "运行维护"));
    await expect(repo).toHaveValue("");
    const gc = dialog.getByRole("checkbox", { name: text("Run garbage collection after verification", "巡检后回收对象") });
    await expect(gc).not.toBeChecked();
    await all.check();
    await expect(repo).toBeDisabled();
    await gc.check();
    await next.click();
    await expect(dialog).toContainText(text("All repositories", "全部仓库"));
    await expect(dialog).toContainText(text("cannot be undone", "不可撤销"));
    await expect(button(text("Confirm garbage collection", "确认回收对象"))).toBeDisabled();
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await close();

    await open(text("Create backup", "创建备份"));
    const name = dialog.getByLabel(text("Backup name", "备份名称"));
    await name.fill("../invalid");
    await next.click();
    await expect(dialog.getByRole("alert")).toContainText(text("valid backup name", "有效的备份名称"));
    await name.fill("nightly");
    await next.click();
    await expect(button(text("Confirm creation", "确认创建"))).toBeDisabled();
    await close();

    await open(text("Rotate token", "轮换令牌"));
    await expect(dialog.getByLabel(text("Service token ID", "服务令牌 ID"))).toBeVisible();
    await expect(button(text("Prepare new token", "准备新令牌"))).toBeDisabled();
    await close();
    for (const [start, confirm] of [
      [text("Cancel task", "取消任务"), text("Confirm cancellation", "确认取消任务")],
      [text("Retry task", "重试任务"), text("Confirm retry", "确认重试任务")],
    ]) {
      await open(start);
      await expect(button(confirm)).toBeDisabled();
      await button(text("Cancel", "取消")).click();
      await expect(dialog).toHaveCount(0);
    }
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
