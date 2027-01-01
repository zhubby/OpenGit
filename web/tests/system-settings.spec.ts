/**
 * [INPUT]: 系统配置默认值、磁盘预留字节数、极端数值、缺失字段、超大版本号和 Web 演示模式。
 * [OUTPUT]: 验证配置读写边界、额外响应字段隔离、管理员导航、只读表单和邮箱弹窗布局与焦点恢复。
 * [POS]: 系统配置纯函数与演示回归，真实管理员授权和保存另由集成套件验证。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import {
  defaultSystemSettings, parseSystemSettings, projectSystemSettings, settingKeys, systemLimits,
} from "../lib/admin/settings";

test("system settings preserve uint64 revisions and only project public fields", () => {
  const defaults = defaultSystemSettings();
  expect(defaults).toEqual({
    revision: "0", gitTransfers: 16, lfsTransfers: 32, fileTransfers: 64, archiveTransfers: 8,
    totalTransfers: 96, transferWaitMs: 1500, subscriptions: 64, subscriptionQueries: 4,
    webSubscriptions: 64, webReaders: 256, retrySeconds: 15, requestsPerMinute: 6000,
    verifyIntervalSeconds: 0, gcIntervalSeconds: 0, refRetentionDays: 30, minFreeBytes: 67108864,
  });
  expect(projectSystemSettings({ ...defaults, minFreeBytes: "9007199254740991" }).minFreeBytes).toBe(Number.MAX_SAFE_INTEGER);
  for (const minFreeBytes of ["9007199254740992", "-1", "1e2", " 0", "1.5", "01"]) {
    expect(() => projectSystemSettings({ ...defaults, minFreeBytes })).toThrow();
  }
  const max = { ...defaults, revision: "18446744073709551615" };
  expect(projectSystemSettings({ ...max, internal: true })).toEqual(max);
  for (const revision of [null, undefined, 0, 1, "", "00", "01", " 1", "-1", "+1", "1.5", "1e2", "18446744073709551616"]) {
    expect(parseSystemSettings({ ...defaults, revision })).toBeNull();
  }
  expect(() => projectSystemSettings({ revision: "0" })).toThrow();
});

test("system settings read legacy rates but only save zero or at least 60 requests per minute", () => {
  const defaults = defaultSystemSettings();
  for (const requestsPerMinute of [1, 59]) {
    const legacy = { ...defaults, requestsPerMinute };
    expect(projectSystemSettings(legacy)).toEqual(legacy);
    expect(parseSystemSettings(legacy)).toBeNull();
  }
  for (const requestsPerMinute of [0, 60, 61]) {
    const settings = { ...defaults, requestsPerMinute };
    expect(parseSystemSettings(settings)).toEqual(settings);
  }
});

test("system settings accept independent caps and reject missing or malformed integers", () => {
  const settings = { ...defaultSystemSettings(), transferWaitMs: 0, requestsPerMinute: 0, totalTransfers: 1 };
  expect(parseSystemSettings(settings)).toEqual(settings);
  for (const key of settingKeys) {
    const { min, max } = systemLimits[key];
    for (const value of [min, max]) {
      expect(parseSystemSettings({ ...settings, [key]: value })?.[key]).toBe(value);
    }
    for (const value of [undefined, null, false, String(min), min - 1, max + 1, 1.5, NaN, Infinity]) {
      expect(parseSystemSettings({ ...settings, [key]: value }), key).toBeNull();
    }
  }
});

test("admin settings preview lists every default and stays read-only", async ({ page }) => {
  test.skip(!!process.env.OPENGIT_TEST_URL, "Requires fixture mode.");
  await page.goto("/admin/health");
  await page.getByRole("link", { name: "System settings", exact: true }).click();
  await expect(page).toHaveURL("/admin/settings");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("System settings");
  const form = page.locator("#system-settings");
  await expect(form.getByText(/Default settings are read-only/)).toBeVisible();
  await expect(form.getByRole("spinbutton")).toHaveCount(settingKeys.length);
  for (const key of settingKeys) {
    const field = form.locator('input[name="' + key + '"]');
    await expect(field).toHaveValue(String(systemLimits[key].initial));
    await expect(field).toBeDisabled();
  }
  await expect(form.getByRole("button", { name: "Restore defaults" })).toBeDisabled();
  await expect(form.getByRole("button", { name: "Save changes" })).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("SMTP fields align across the server and credentials rows and stack on phones", async ({ page }) => {
  test.skip(!!process.env.OPENGIT_TEST_URL, "Requires fixture mode.");
  await page.goto("/admin/settings?section=mail");
  const edit = page.getByRole("button", { name: "Edit SMTP settings" });
  await expect(page.getByLabel("SMTP host")).toHaveCount(0);
  await expect(edit).toBeEnabled();
  await edit.press("Enter");
  const dialog = page.getByRole("dialog", { name: "SMTP settings" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Save settings" })).toBeDisabled();
  await expect(dialog.getByLabel("SMTP host")).toBeDisabled();
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  const fields = ["Sender address", "SMTP host", "Connection security", "Port", "SMTP username", "SMTP password"];
  const boxes = await Promise.all(fields.map(name => dialog.getByLabel(name, { exact: true }).evaluate(element => {
    const { left, right, top, height } = element.getBoundingClientRect();
    return { left, right, top, height };
  })));
  const [sender, host, security, port, username, password] = boxes;
  for (const box of boxes) expect(box.height).toBe(sender.height);
  if (page.viewportSize()!.width >= 768) {
    expect([host.left, host.right]).toEqual([username.left, username.right]);
    expect([security.left, port.right]).toEqual([password.left, password.right]);
    expect([security.top, port.top]).toEqual([host.top, host.top]);
    expect(username.top).toBe(password.top);
  } else if (page.viewportSize()!.width < 480) {
    for (const [i, box] of boxes.entries()) {
      expect([box.left, box.right]).toEqual([sender.left, sender.right]);
      if (i) expect(box.top).toBeGreaterThan(boxes[i - 1].top + boxes[i - 1].height);
    }
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(edit).toBeFocused();
});
