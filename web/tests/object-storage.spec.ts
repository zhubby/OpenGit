/**
 * [INPUT]: 本地目录、S3 目标与只写凭据、Core 设置快照以及双语只读系统配置页。
 * [OUTPUT]: 校验密钥脱敏、版本和目标边界、凭据复用、存储方式切换、双语弹窗布局与关闭后的焦点恢复。
 * [POS]: 纯函数检查不访问存储服务。演示页只在本地样例模式运行。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { localStorageDefaults, objectStoragePatch, projectObjectStorage, sameStorageTarget } from "../lib/admin/object-storage";

const target = { endpoint: "https://s3.example.org", bucket: "test.bucket", region: "us-east-1", prefix: "org/files", pathStyle: true };
const patch = { ...target, enabled: true, revision: "18446744073709551615" };
const credentials = { accessKeyId: "example-id", secretAccessKey: "example-secret" };
const snapshot = { ...patch, localPath: "/mnt/resources", remoteResources: "9007199254740995", remoteAttachments: "9007199254740993", hasCredentials: true };

test.describe("Object storage contract", () => {
  test("projects only public fields and keeps exact counts after disabling uploads", () => {
    expect(projectObjectStorage(localStorageDefaults)).toEqual(localStorageDefaults);
    for (const enabled of [true, false]) {
      const state = { ...snapshot, enabled };
      expect(projectObjectStorage({ ...state, ...credentials, unknown: "private" })).toEqual(state);
    }
    for (const remoteResources of [undefined, "0"]) {
      const legacy = { ...snapshot, remoteResources, localPath: undefined };
      expect(projectObjectStorage(legacy)).toEqual({ ...snapshot, localPath: "", remoteResources: legacy.remoteAttachments });
    }
    for (const malformed of [
      { localPath: "../uploads" }, { remoteResources: "1" }, { remoteResources: null },
      { hasCredentials: false }, { enabled: false, hasCredentials: false }, { remoteAttachments: 5 },
      { revision: "18446744073709551616" }, { endpoint: "https://key@s3.example.org" },
    ]) expect(() => projectObjectStorage({ ...snapshot, ...malformed })).toThrow();
  });

  test("normalizes the origin, supports credential reuse and keeps disk requests separate from S3", () => {
    expect(objectStoragePatch({ ...patch, ...credentials, endpoint: "HTTPS://S3.Example.org:443/" })).toEqual({ ...patch, ...credentials });
    expect(objectStoragePatch(patch)).toEqual({ ...patch, accessKeyId: "", secretAccessKey: "" });
    const disable = { revision: "1", enabled: false };
    expect(objectStoragePatch(disable)).toEqual({ ...disable, localPath: "" });
    for (const localPath of ["", "/mnt/files", "/data/资源 文件"]) {
      const local = { ...disable, localPath };
      expect(objectStoragePatch(local)).toEqual(local);
      expect(objectStoragePatch({ ...patch, localPath })).toBeNull();
    }
    for (const localPath of [0, null, ".", "/", "files", "../files", "/one/../two", "/./files", "/a//b", "/a\nb", "/" + "文".repeat(1400)]) {
      expect(objectStoragePatch({ ...disable, localPath })).toBeNull();
    }
    expect(objectStoragePatch({ ...disable, ...credentials })).toBeNull();
    expect(objectStoragePatch({ ...disable, ...target })).toBeNull();
    expect(sameStorageTarget(target, snapshot)).toBe(true);
    for (const change of [{ endpoint: "https://other.example.org" }, { region: "other" }, { bucket: "other" }, { prefix: "" }, { pathStyle: false }]) {
      expect(sameStorageTarget(target, { ...target, ...change })).toBe(false);
    }
  });

  test("rejects malformed destinations, unpaired credentials and invalid revisions", () => {
    for (const endpoint of [
      "file:///tmp", "https://key:pass@example.org", "https://example.org?x", "https://example.org#x",
      "https://example.org/dir", "https://example.org:0", "https://example..org", "https://-example.org",
    ]) expect(objectStoragePatch({ ...patch, endpoint })).toBeNull();
    expect(objectStoragePatch({ ...patch, endpoint: "http://[::1]:9000" })).toBeTruthy();
    for (const invalid of [
      { revision: 1 }, { revision: "01" }, { revision: "18446744073709551616" }, { enabled: "true" },
      { region: "" }, { bucket: "Test" }, { bucket: "127.0.0.1" }, { bucket: "a..b" },
      { pathStyle: false, endpoint: "https://127.0.0.1" }, { prefix: "org//files" }, { prefix: "../files" },
      { accessKeyId: "" }, { secretAccessKey: "" }, { accessKeyId: "a/b" }, { secretAccessKey: "a b" },
      { accessKeyId: "a".repeat(257) }, { secretAccessKey: "s".repeat(1025) },
    ]) expect(objectStoragePatch({ ...patch, ...credentials, ...invalid })).toBeNull();
  });
});

for (const locale of ["en", "zh-CN"] as const) test.describe("Object storage preview " + locale, () => {
  test.use({ locale });
  test.skip(!!process.env.OPENGIT_TEST_URL, "Requires fixture mode.");

  test("opens and dismisses the read-only dialog without requesting secrets or enabling writes", async ({ page }) => {
    const text = (en: string, zh: string) => locale === "en" ? en : zh;
    const requests: string[] = [];
    const errors: string[] = [];
    page.on("request", request => {
      if (new URL(request.url()).pathname === "/api/admin/settings/object-storage") requests.push(request.method());
    });
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (/MISSING_MESSAGE|INVALID_MESSAGE|hydration/i.test(message.text())) errors.push(message.text()); });
    await page.goto("/admin/settings");
    const title = text("Resource file storage", "资源文件存储");
    await page.getByRole("link", { name: title, exact: true }).click();
    await expect(page).toHaveURL("/admin/settings?section=object-storage");
    const summary = page.getByRole("region", { name: title });
    const trigger = summary.getByRole("button", { name: text("View resource file storage", "查看资源文件存储") });
    const dialog = page.getByRole("dialog", { name: title, exact: true });
    const form = dialog.getByRole("form");
    await expect(summary.getByText(text("Using local disk", "当前使用本地磁盘"))).toBeVisible();
    await expect(page.locator('#object-storage-settings, input[type="password"]')).toHaveCount(0);
    await expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
    await trigger.click();
    await expect(dialog).toBeInViewport({ ratio: 1 });
    expect(await dialog.evaluate(element => element.matches(":modal") && element.scrollWidth <= element.clientWidth)).toBe(true);
    await expect(form.getByText(text("Default settings are read-only.", "仅可查看默认配置。"))).toBeVisible();
    const disk = form.getByRole("radio", { name: text("Local disk", "本地磁盘") });
    const s3 = form.getByRole("radio", { name: text("Object storage", "对象存储") });
    await expect(disk).toBeChecked();
    await expect(disk).toBeFocused();
    await expect(form.getByLabel(text("Local path", "本地路径"))).toBeDisabled();
    await expect(form.locator('input[type="password"]')).toHaveCount(0);
    await expect(form.getByRole("button", { name: text("Test path", "测试路径") })).toBeDisabled();
    await disk.press("ArrowRight");
    await expect(s3).toBeChecked();
    await expect(form.locator('[name="localPath"]')).toHaveCount(0);
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await expect(form.locator('[name="pathStyle"]')).toBeChecked();
    await expect(form.locator('[name="region"]')).toHaveValue("us-east-1");
    await expect(form.locator('input[type="password"]')).toHaveCount(2);
    for (const key of ["accessKeyId", "secretAccessKey"]) await expect(form.locator('[name="' + key + '"]')).toHaveValue("");
    await expect(form.getByRole("button", { name: text("Test connection", "测试连接") })).toBeDisabled();
    await expect(form.locator("input:enabled:not([type=radio])")).toHaveCount(0);
    await disk.check();
    await expect(form.locator('input[type="password"]')).toHaveCount(0);
    await expect(form.getByRole("button", { name: text("Save changes", "保存更改") })).toBeDisabled();
    for (const action of ["Escape", text("Cancel", "取消"), text("Close", "关闭")]) {
      if (action === "Escape") await page.keyboard.press(action);
      else {
        await trigger.click();
        await dialog.getByRole("button", { name: action, exact: true }).click();
      }
      await expect(page.locator('#object-storage-settings, input[type="password"]')).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(requests).toEqual([]);
    expect(errors).toEqual([]);
  });
});
