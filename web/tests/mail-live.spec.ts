/**
 * [INPUT]: 临时 TLS 实例、管理员和收件人、关注仓库与仅回环的 SMTP 接收器。
 * [OUTPUT]: 验证系统邮箱分区权限、双语配置弹窗与草稿清除、旧入口无跳转、凭据脱敏、测试邮件的成功与拒收、收件地址确认、真实通知投递与停用。
 * [POS]: 完整一次性 runner 专用，绝不连接外部邮件服务或现有集群。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readFileSync } from "node:fs";
import { receiver } from "./helpers/smtp";
import { expect, test, type APIRequestContext } from "@playwright/test";

const env = process.env;
const extended = env.OPENGIT_TEST_REQUIRE_EXTENDED === "1";
const control = env.OPENGIT_TEST_CONTROL_URL;
if (extended && (!control?.startsWith("http://127.0.0.1:") || !env.OPENGIT_TEST_URL?.startsWith("https://127.0.0.1:")
    || !env.OPENGIT_TEST_TOKEN_FILE || !env.OPENGIT_TEST_READER_TOKEN_FILE || env.OPENGIT_TEST_ALLOW_WRITES !== "1")) {
  throw new Error("Mail tests require disposable accounts and loopback endpoints.");
}
const preferences = "/api/account/notifications";
const mailSection = "/admin/settings?section=mail";
const system = "/api/admin/mail";
const testMail = system + "/test";

async function proof(request: APIRequestContext) {
  const response = await request.get("/api/auth/csrf");
  expect(response.status()).toBe(200);
  return { origin: new URL(response.url()).origin, "x-csrf-token": (await response.json()).data.token };
}

async function login(request: APIRequestContext, file: string) {
  const response = await request.post("/api/auth/session", {
    headers: await proof(request), data: { token: readFileSync(file, "utf8").trim() },
  });
  expect(response.status()).toBe(200);
}

test.describe("real email delivery", () => {
  test.skip(!extended, "Requires the disposable TLS integration runner.");
  test.use({ ignoreHTTPSErrors: true });

  test("protects system settings, tests SMTP, verifies an address and sends a new inbox notification", async ({ page, browser }) => {
    test.setTimeout(90_000);
    const admin = page.request;
    const reader = await browser.newContext({ locale: "en", baseURL: env.OPENGIT_TEST_URL, ignoreHTTPSErrors: true, viewport: { width: 320, height: 640 } });
    const user = reader.request;
    const rejectedRecipient = "reject@example.test";
    const smtp = await receiver(rejectedRecipient);
    const email = "reader@example.test";
    const sender = "system@example.test";
    const recipient = "test+admin@example.test";
    const local = { enabled: false, security: "local", host: "127.0.0.1", port: smtp.port, sender, username: "" };
    try {
      expect((await admin.get(system)).status()).toBe(401);
      expect((await admin.post(testMail, { data: { recipient } })).status()).toBe(401);
      expect((await user.get(preferences)).status()).toBe(401);
      const redirect = await user.get(mailSection, { maxRedirects: 0 });
      expect([303, 307]).toContain(redirect.status());
      expect(new URL(redirect.headers().location, redirect.url()).pathname).toBe("/login");
      await login(admin, env.OPENGIT_TEST_TOKEN_FILE!);
      await login(user, env.OPENGIT_TEST_READER_TOKEN_FILE!);
      expect((await user.get(system)).status()).toBe(403);
      expect((await user.patch(system, { headers: await proof(user), data: local })).status()).toBe(403);
      expect((await user.post(testMail, { headers: await proof(user), data: { recipient } })).status()).toBe(403);
      expect((await admin.post(testMail, { data: { recipient } })).status()).toBe(403);
      for (const data of [{}, { recipient, host: local.host }, { recipient: "bad" }, { recipient: recipient + "\r\nBcc: " + email }]) {
        expect((await admin.post(testMail, { headers: await proof(admin), data })).status()).toBe(400);
      }
      expect((await user.get(mailSection, { maxRedirects: 0 })).status()).toBe(404);
      const retired = await admin.get("/admin/mail", { maxRedirects: 0 });
      expect(retired.status()).toBe(404);
      expect(retired.headers().location).toBeUndefined();
      expect((await admin.patch(system, { data: local })).status()).toBe(403);
      expect((await user.patch(preferences, { data: { email, enabled: true } })).status()).toBe(403);
      expect((await user.patch(preferences, { headers: await proof(user), data: { email, enabled: true, verified: true } })).status()).toBe(400);
      expect((await user.get(preferences + "?login=alice")).status()).toBe(400);
      const account = await reader.newPage();
      await account.goto("/account/notifications");
      await expect(account.getByText("Unavailable", { exact: true })).toBeVisible();
      await expect(account.locator(`a[href="${mailSection}"]`)).toHaveCount(0);

      const secret = crypto.randomUUID();
      const disabled = { ...local, security: "tls", username: "mailer", password: secret };
      const stored = await admin.patch(system, { headers: await proof(admin), data: disabled });
      expect(stored.status()).toBe(200);
      for (const result of [stored, await admin.get(system)]) {
        expect(result.headers()["cache-control"]).toContain("no-store");
        const body = await result.json();
        expect(JSON.stringify(body).includes(secret)).toBe(false);
        expect(body.data).not.toHaveProperty("password");
        expect(body.data.hasPassword).toBe(true);
      }
      await page.goto("/admin/health");
      const navigation = page.getByRole("navigation", { name: "Admin navigation" });
      await expect(navigation.getByRole("link", { name: "System email" })).toHaveCount(0);
      await navigation.getByRole("link", { name: "System settings" }).click();
      await page.getByRole("navigation", { name: "System settings sections" }).getByRole("link", { name: "System email" }).click();
      await expect(page).toHaveURL(mailSection);
      const address = page.getByLabel("Recipient address");
      const send = page.getByRole("button", { name: "Send test email" });
      await expect(address).toBeDisabled();
      await expect(send).toBeDisabled();
      expect((await admin.post(testMail, { headers: await proof(admin), data: { recipient } })).status()).toBe(412);
      const edit = page.getByRole("button", { name: "Edit SMTP settings" });
      const dialog = page.getByRole("dialog", { name: "SMTP settings" });
      const password = dialog.getByLabel("SMTP password");
      const host = dialog.getByLabel("SMTP host");
      await expect(page.getByLabel("SMTP password")).toHaveCount(0);
      await edit.click();
      await expect(dialog.getByLabel("Sender address")).toBeFocused();
      await expect(password).toHaveValue("");
      await expect(password).toHaveAttribute("placeholder", "Password saved");
      expect((await page.content()).includes(secret)).toBe(false);
      await password.fill(crypto.randomUUID());
      await host.fill("unused.example.test");
      await expect(password).toHaveValue("");
      await expect(password).toHaveAttribute("required", "");
      await password.fill(crypto.randomUUID());
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(edit).toBeFocused();
      await edit.click();
      await expect(password).toHaveValue("");
      await expect(host).toHaveValue(local.host);
      await expect(password).not.toHaveAttribute("required");
      await page.getByRole("combobox", { name: "Connection security" }).click();
      await page.getByRole("option", { name: "Local relay" }).click();
      await page.getByLabel("Port", { exact: true }).fill(String(smtp.port));
      await page.getByRole("checkbox", { name: "Enable outgoing email" }).check();
      await host.fill("invalid_host");
      await dialog.getByRole("button", { name: "Save settings" }).click();
      await expect(dialog.getByRole("alert")).toHaveText("Check the SMTP server, sender address and credentials.");
      await host.fill(local.host);
      await page.getByRole("button", { name: "Save settings" }).click();
      await expect(page.locator('[data-notify="success"]')).toHaveText("Email settings saved.");
      await expect(dialog).toHaveCount(0);
      await expect(edit).toBeFocused();
      await expect(page.getByRole("region", { name: "SMTP settings" })).toContainText("Sending enabled");
      expect((await (await admin.get(system)).json()).data).toEqual({ ...local, enabled: true, hasPassword: false });
      await address.fill(recipient);
      await edit.click();
      await dialog.getByLabel("Sender address").fill("unsaved@example.test");
      await expect(page.locator('form[aria-labelledby="test-email-heading"] button[type="submit"]')).toBeDisabled();
      await expect(dialog.getByText("Save your changes before sending a test email.")).toBeVisible();
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(edit).toBeFocused();
      await expect(address).toHaveValue(recipient);
      await expect(send).toBeEnabled();
      await expect(page.getByRole("region", { name: "SMTP settings" })).toContainText(sender);
      expect(smtp.messages).toHaveLength(0);
      const accepted = page.waitForResponse(response => new URL(response.url()).pathname === testMail);
      await send.click();
      const confirmation = await accepted;
      expect(confirmation.request().postDataJSON()).toEqual({ recipient });
      expect(confirmation.headers()["cache-control"]).toContain("no-store");
      expect((await confirmation.json()).data).toEqual({ sent: true });
      await expect(page.locator('[data-notify="success"]')).toContainText("The SMTP server accepted the test email.");
      expect(smtp.messages).toHaveLength(1);
      const message = smtp.messages.shift()!;
      expect(message).toContain("Subject: OpenGit test email");
      expect(message).toContain("From: " + sender);
      expect(message).toContain("To: " + recipient);
      expect(message.includes(secret)).toBe(false);
      expect((await (await admin.get(system)).json()).data).toEqual({ ...local, enabled: true, hasPassword: false });
      const compact = await browser.newPage({
        locale: "zh-CN", baseURL: env.OPENGIT_TEST_URL, ignoreHTTPSErrors: true, viewport: { width: 320, height: 640 },
        storageState: await page.context().storageState(),
      });
      try {
        await compact.goto(mailSection);
        await expect(compact).toHaveURL(mailSection);
        await expect(compact.locator("html")).toHaveAttribute("lang", "zh-CN");
        await compact.getByRole("button", { name: "编辑 SMTP 设置" }).click();
        const compactDialog = compact.getByRole("dialog", { name: "SMTP 设置" });
        await expect(compactDialog.getByLabel("发件邮箱")).toHaveValue(sender);
        expect(await compactDialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
        await compactDialog.getByRole("button", { name: "关闭" }).click();
        await expect(compactDialog).toHaveCount(0);
        await compact.getByLabel("收件邮箱").fill(rejectedRecipient);
        const rejected = compact.waitForResponse(response => new URL(response.url()).pathname === testMail);
        await compact.getByRole("button", { name: "发送测试邮件" }).click();
        const failure = await rejected;
        expect(failure.status()).toBe(412);
        expect(await failure.text()).not.toContain("private relay detail");
        await expect(compact.getByRole("form", { name: "测试邮件" }).getByRole("alert")).toContainText("未能发送测试邮件");
        expect(await compact.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      } finally { await compact.close(); }
      expect(smtp.messages).toHaveLength(0);

      await account.goto("/account/preferences");
      await account.locator('nav a[href="/account/notifications"]').click();
      await account.getByLabel("Email address", { exact: true }).fill(email);
      await account.getByRole("button", { name: "Send verification code" }).click();
      const notice = account.locator('[data-notify="success"]');
      await expect(notice).toHaveText("Verification email queued. Check your inbox.");
      await expect(account.getByText("Verification required", { exact: true })).toBeVisible();
      await expect.poll(() => smtp.messages.length, { timeout: 20_000 }).toBe(1);
      const code = smtp.messages[0].split("\n\n").slice(1).join("\n").match(/\b\d{6}\b/)?.[0];
      expect(Boolean(code)).toBe(true);
      const input = account.getByLabel("Verification code", { exact: true });
      await input.fill(code === "111111" ? "222222" : "111111");
      await account.getByRole("button", { name: "Verify email" }).click();
      await expect(account.getByRole("region", { name: "Email notifications" }).getByRole("alert")).toContainText("Invalid or expired code");
      await input.fill(code!);
      await account.getByRole("button", { name: "Verify email" }).click();
      await expect(notice).toHaveText("Email notifications are on.");
      expect(await account.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect((await (await user.get(preferences)).json()).data).toEqual({ email, enabled: true, verified: true, available: true });
      expect((await (await admin.get(preferences)).json()).data.email).toBe("");
      await account.reload();
      await expect(account.getByLabel("Email address", { exact: true })).toHaveValue(email);

      const marker = "Private comment " + crypto.randomUUID();
      expect((await user.post(control + "/comment", { data: { login: "writer", body: marker } })).status()).toBe(200);
      await expect.poll(() => smtp.messages.length, { timeout: 20_000 }).toBe(2);
      expect(smtp.messages[1]).toContain(email);
      expect(smtp.messages[1]).toContain(sender);
      expect(smtp.messages[1]).not.toContain(marker);
      await account.getByRole("button", { name: "Turn off email notifications" }).click();
      await expect(notice).toHaveText("Email notifications are off.");
      expect((await (await user.get(preferences)).json()).data.enabled).toBe(false);
      expect((await admin.patch(system, { headers: await proof(admin), data: local })).status()).toBe(200);
      expect((await (await user.get(preferences)).json()).data.available).toBe(false);
    } finally {
      smtp.close();
      await reader.close();
    }
  });
});
