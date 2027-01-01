/**
 * [INPUT]: 隔离 TLS 管理员页面、资源文件存储接口及其初始脱敏快照。
 * [OUTPUT]: 核对弹窗关闭、草稿与密钥清理、焦点恢复、磁盘与 S3 读写测试、保存回读与恢复默认位置。
 * [POS]: 仅由 admin-live 调用，使用临时目录、随机凭据与本机临时 HTTPS 接收器。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, type Page } from "@playwright/test";
import type { ObjectStorageSettings } from "../../lib/admin/object-storage";

export async function checkObjectStorage(page: Page, storage: string, initial: ObjectStorageSettings) {
  const origin = process.env.OPENGIT_TEST_WEBHOOK_ORIGIN;
  if (!origin || !/^https:\/\/localhost:\d+$/.test(origin)) throw new Error("Disposable TLS receiver required");
  const localPath = process.env.OPENGIT_TEST_RESOURCE_DIR;
  if (!localPath) throw new Error("Disposable resource directory required");
  const summary = page.locator("section[aria-labelledby=storage-heading]");
  const edit = summary.getByRole("button", { name: "Edit resource file storage", exact: true });
  const dialog = page.getByRole("dialog", { name: "Resource file storage", exact: true });
  const form = dialog.locator("#object-storage-settings");
  const input = (name: string) => form.locator(`[name="${name}"]`);
  const disk = form.getByRole("radio", { name: "Local disk", exact: true });
  const object = form.getByRole("radio", { name: "Object storage", exact: true });
  const key = crypto.randomUUID();
  const secret = crypto.randomUUID();

  async function open() {
    await edit.click();
    await expect(dialog).toBeVisible();
  }

  async function checkEmptyCredentials() {
    await expect(input("localPath")).toHaveCount(0);
    await expect(input("accessKeyId")).toHaveValue("");
    await expect(input("secretAccessKey")).toHaveValue("");
  }

  async function closed() {
    await expect(page.locator("#object-storage-settings")).toHaveCount(0);
    await expect(edit).toBeFocused();
  }

  async function submit(method: "POST" | "PATCH"): Promise<ObjectStorageSettings> {
    const local = await disk.isChecked();
    const response = (verb: string) => page.waitForResponse(r =>
      new URL(r.url()).pathname === storage && r.request().method() === verb);
    const [write, read] = await Promise.all([
      response(method), method === "PATCH" ? response("GET") : undefined,
      form.locator(method === "POST" ? "#object-storage-test" : "[type=submit]").click(),
    ]);
    expect(write.status()).toBe(200);
    const payload = write.request().postDataJSON();
    if (local) expect(Object.keys(payload).sort()).toEqual(["enabled", "localPath", "revision"]);
    else expect(payload).not.toHaveProperty("localPath");
    if (read) {
      expect(read.status()).toBe(200);
      await closed();
    } else {
      await expect(dialog.getByText(local ? "Path test passed" : "Connection test passed", { exact: true })).toBeVisible();
      await expect(object).toBeEnabled();
    }
    const snapshot = await page.request.get(storage);
    expect(snapshot.status()).toBe(200);
    const text = await snapshot.text();
    for (const value of [key, secret]) expect(text.includes(value)).toBe(false);
    return JSON.parse(text).data;
  }

  await page.goto("/admin/settings?section=object-storage");
  await expect(summary).toContainText("Using local disk");
  await expect(page.locator("#object-storage-settings")).toHaveCount(0);
  for (const action of ["Escape", "Cancel"]) {
    await open();
    await expect(disk).toBeChecked();
    await expect(input("localPath")).toHaveValue(initial.localPath);
    await expect(input("bucket")).toHaveCount(0);
    await object.check();
    await checkEmptyCredentials();
    await expect(input("bucket")).toHaveValue(initial.bucket);
    await input("bucket").fill("discarded");
    await input("accessKeyId").fill(crypto.randomUUID());
    await input("secretAccessKey").fill(crypto.randomUUID());
    if (action === "Escape") await page.keyboard.press("Escape");
    else await dialog.getByRole("button", { name: action, exact: true }).click();
    await closed();
  }

  await open();
  await expect(disk).toBeChecked();
  await input("localPath").fill(localPath);
  expect(await submit("POST")).toEqual(initial);
  const local = await submit("PATCH");
  expect(local).toMatchObject({ enabled: false, localPath });
  expect(local.revision).not.toBe(initial.revision);
  await expect(summary).toContainText(localPath);

  await page.reload();
  await open();
  await expect(input("localPath")).toHaveValue(localPath);
  await object.check();
  await checkEmptyCredentials();
  await expect(input("bucket")).toHaveValue(initial.bucket);
  await input("accessKeyId").fill(crypto.randomUUID());
  await input("secretAccessKey").fill(crypto.randomUUID());
  await disk.check();
  await expect(form.locator('input[type="password"]')).toHaveCount(0);
  await object.check();
  await checkEmptyCredentials();
  await input("endpoint").fill(origin);
  await input("bucket").fill("opengit-test");
  await input("accessKeyId").fill(key);
  await input("secretAccessKey").fill(secret);
  expect(await submit("POST")).toEqual(local);
  const saved = await submit("PATCH");
  expect(saved).toMatchObject({ enabled: true, hasCredentials: true, endpoint: origin, bucket: "opengit-test" });
  expect(saved.revision).not.toBe(local.revision);
  await expect(summary).toContainText("Using S3");
  await expect(summary).toContainText(saved.bucket);

  await open();
  await expect(object).toBeChecked();
  await checkEmptyCredentials();
  await expect(input("endpoint")).toHaveValue(origin);
  await expect(input("bucket")).toHaveValue(saved.bucket);
  await disk.check();
  await input("localPath").clear();
  const disabled = await submit("PATCH");
  expect(disabled).toMatchObject({ enabled: false, localPath: "", hasCredentials: true, endpoint: origin, bucket: saved.bucket });
  expect(disabled.revision).not.toBe(saved.revision);
  await expect(summary).toContainText("Using local disk");
  await expect(summary).toContainText("Default storage location");
  await expect(summary).not.toContainText(saved.bucket);
}
