/**
 * [INPUT]: 临时 TLS、独立账号、回环 SMTP、Git HTTPS、注册策略和过期动作注入。
 * [OUTPUT]: 真实注册、补发验证、密码重置、二次登录与撤销和匿名 Git 访问的跨库回归。
 * [POS]: 仅用于一次性 runner，独立注册限频窗口，所有凭据都在内存或 runner 的临时目录中处理。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { execFile } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { openGitClient } from "../lib/opengit/grpc";
import { receiver } from "./helpers/smtp";

const env = process.env;
const enabled = env.OPENGIT_TEST_REQUIRE_EXTENDED === "1";
const control = env.OPENGIT_TEST_CONTROL_URL;
const loopback = /^https:\/\/127\.0\.0\.1:\d+$/;
if (enabled && (!/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{48}$/.test(control ?? "") ||
  !loopback.test(env.OPENGIT_TEST_URL ?? "") || !loopback.test(env.OPENGIT_GIT_HTTP_ORIGIN ?? "") ||
  !/^127\.0\.0\.1:\d+$/.test(env.OPENGIT_GRPC_TARGET ?? "") || !env.OPENGIT_GRPC_CA_FILE ||
  !env.OPENGIT_TEST_TOKEN_FILE || !env.OPENGIT_TEST_SSH_DIRECTORY || env.OPENGIT_TEST_ALLOW_WRITES !== "1")) {
  throw new Error("Account security acceptance requires the disposable TLS runner.");
}
test.skip(!enabled, "Requires the disposable TLS integration runner.");
test.use({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 } });
const password = () => "security-secret-" + randomBytes(16).toString("hex");
const user = () => {
  const login = "security-" + randomBytes(6).toString("hex");
  return { login, email: login + "@example.test", password: password() };
};

async function proof(request: APIRequestContext) {
  const response = await request.get("/api/auth/csrf");
  expect(response.status()).toBe(200);
  return { origin: new URL(response.url()).origin, "x-csrf-token": (await response.json()).data.token };
}
async function post(request: APIRequestContext, route: string, data: Record<string, unknown>) {
  return request.post("/api/auth/" + route, { headers: await proof(request), data });
}
async function adminLogin(request: APIRequestContext) {
  const token = readFileSync(env.OPENGIT_TEST_TOKEN_FILE!, "utf8").trim();
  expect((await post(request, "session", { token })).status()).toBe(200);
}
async function command(request: APIRequestContext, route: string, data: Record<string, unknown>) {
  expect((await request.post(control + "/" + route, { data })).status()).toBe(200);
}

// 其他套件同样从回环地址注册临时用户。仅在套件边界重启自有 Core，
// 保留全部数据和生产限频，避免前序用例的注册次数影响策略断言。
test.beforeAll(async ({ request }) => {
  if (!enabled) return;
  await command(request, "restart-opengit", {});
  expect((await request.get("/api/ready")).status()).toBe(200);
});

async function mailFixture(admin: APIRequestContext, run: (messages: string[]) => Promise<void>) {
  await adminLogin(admin);
  const smtp = await receiver();
  const set = async (enabled: boolean) => {
    const data = { enabled, security: "local", host: "127.0.0.1", port: smtp.port, sender: "system@example.test", username: "" };
    expect((await admin.patch("/api/admin/mail", { headers: await proof(admin), data })).status()).toBe(200);
  };
  try {
    await set(true);
    await run(smtp.messages);
  } finally {
    try { await set(false); } finally { smtp.close(); }
  }
}
async function action(messages: string[], email: string, kind: "email" | "reset", index = 0) {
  const find = () => messages.filter(message => message.includes(email))
    .flatMap(message => message.match(new RegExp("og_" + kind + "_[a-f0-9]{64}", "g")) ?? []);
  await expect.poll(() => find().length, { timeout: 20_000 }).toBe(index + 1);
  return find()[index];
}
async function submit(page: Page, route: string, id: string, status: number) {
  const response = page.waitForResponse(value => value.url().endsWith("/api/auth/" + route) && value.request().method() === "POST");
  await page.locator("#" + id).press("Enter");
  const result = await response;
  expect(result.status(), route).toBe(status);
}

test("enforces registration modes and verifies the emailed token once", async ({ page, request }) => {
  test.setTimeout(90_000);
  const policy = (mode: string, requireEmailVerify = false) => command(request, "registration", { mode, requireEmailVerify });
  const client = page.request;
  await mailFixture(request, async messages => {
    try {
      for (const mode of ["closed", "invite_only"]) {
        await policy(mode, true);
        expect((await post(client, "register", user())).status(), mode).toBe(412);
      }
      await policy("open", true);
      const pending = user();
      expect((await post(client, "register", pending)).status()).toBe(202);
      const expired = await action(messages, pending.email, "email");
      await command(request, "expire-action", { account: pending.login, kind: "verify" });
      expect((await post(client, "email-verification", { token: expired })).status()).toBe(401);
      expect((await client.get("/api/session")).status()).toBe(401);
      await page.goto("/verify-email");
      await page.getByRole("link", { name: /Need a new token/ }).click();
      await expect(page).toHaveURL(/\/register$/);
      await page.locator("#register-login").fill(pending.login);
      await page.locator("#register-email").fill(pending.email);
      await page.locator("#register-password").fill(pending.password);
      await page.locator("#register-confirmation").fill(pending.password);
      await submit(page, "register", "register-confirmation", 202);
      await expect(page).toHaveURL(/\/verify-email$/);
      const replacement = await action(messages, pending.email, "email", 1);
      expect((await post(client, "email-verification", { token: expired })).status()).toBe(401);
      expect((await post(client, "email-verification", { token: replacement })).status()).toBe(200);
      expect((await post(client, "logout", {})).status()).toBe(204);
      await policy("verified_email");
      const { login, email, password } = user();
      await page.goto("/register");
      await page.locator("#register-login").fill(login);
      await page.locator("#register-email").fill(email);
      await page.locator("#register-password").fill(password);
      await page.locator("#register-confirmation").fill(password);
      await submit(page, "register", "register-confirmation", 202);
      await expect(page).toHaveURL(/\/verify-email$/);
      expect((await client.get("/api/session")).status()).toBe(401);
      expect((await post(client, "login", { login, password })).status()).toBe(401);
      const token = await action(messages, email, "email");
      expect((await post(client, "email-verification", { token, login: pending.login })).status()).toBe(400);
      expect((await post(client, "reset-password", { token, password })).status()).toBe(401);
      await page.locator("#email-token").fill(token);
      await submit(page, "email-verification", "email-token", 200);
      await expect(page.getByText("Email verified. Your OpenGit session is ready.")).toBeVisible();
      expect((await (await client.get("/api/session")).json()).data.login).toBe(login);
      expect((await post(client, "email-verification", { token })).status()).toBe(401);
      await page.getByRole("link", { name: "Open your home" }).click();
      await expect(page.getByRole("region", { name: "Home summary" })).toContainText(login);
    } finally { await policy("open"); }
  });
});

test("resets a password by email, revokes sessions and tokens, and retains the SSH key", async ({ page, request, browser }) => {
  test.setTimeout(90_000);
  const { login, email, password: old } = user();
  const next = password();
  const client = page.request;
  const core = openGitClient();
  const token = String((await core.register({ login, email, password: old })).token);
  const other = await browser.newContext({ baseURL: env.OPENGIT_TEST_URL, ignoreHTTPSErrors: true });
  const keys = "/api/account/ssh-keys";
  try {
    expect((await post(other.request, "session", { token })).status()).toBe(200);
    const publicKey = readFileSync(path.join(env.OPENGIT_TEST_SSH_DIRECTORY!, "client.pub"), "utf8").trim();
    const added = await other.request.post(keys, { headers: await proof(other.request), data: { title: "Security test", publicKey } });
    expect(added.status()).toBe(201);
    const key = (await added.json()).data.key;
    await mailFixture(request, async messages => {
      const unknown = await post(client, "forgot-password", { email: user().email });
      expect(unknown.status()).toBe(202);
      const expired = await post(client, "forgot-password", { email });
      expect(expired.status()).toBe(202);
      expect((await unknown.json()).data).toEqual((await expired.json()).data);
      const first = await action(messages, email, "reset");
      await command(request, "expire-action", { account: login, kind: "reset" });
      expect((await post(client, "reset-password", { token: first, password: next })).status()).toBe(401);
      expect((await other.request.get("/api/session")).status()).toBe(200);
      await page.goto("/login");
      await page.getByRole("link", { name: "Forgot your password?" }).click();
      await page.locator("#forgot-email").fill(email);
      await submit(page, "forgot-password", "forgot-email", 202);
      await page.getByRole("link", { name: "Reset your password" }).click();
      const reset = await action(messages, email, "reset", 1);
      expect((await post(client, "reset-password", { token: reset, login: "alice", password: next })).status()).toBe(400);
      await page.locator("#reset-token").fill(reset);
      await page.locator("#reset-password").fill(next);
      await page.locator("#reset-confirmation").fill(next);
      await submit(page, "reset-password", "reset-confirmation", 200);
      await expect(page.getByText("Your password was reset. Sign in with the new password.")).toBeVisible();
      expect((await post(client, "reset-password", { token: reset, password: old })).status()).toBe(401);
      expect((await other.request.get("/api/session")).status()).toBe(401);
      expect((await post(other.request, "session", { token })).status()).toBe(401);
      expect((await post(client, "login", { login, password: old })).status()).toBe(401);
      await page.getByRole("link", { name: /Sign in →/ }).click();
      await page.locator("#login-login").fill(email);
      await page.locator("#login-password").fill(next);
      await submit(page, "login", "login-password", 200);
      await expect(page.getByRole("region", { name: "Home summary" })).toContainText(login);
      expect((await (await client.get(keys)).json()).data.keys).toEqual([key]);
      const changed = await post(client, "password", { currentPassword: next, password: old });
      expect(changed.status()).toBe(204);
      expect((await client.get("/api/session")).status()).toBe(401);
      expect((await post(client, "login", { login, password: old })).status()).toBe(200);
      expect((await (await client.get(keys)).json()).data.keys).toEqual([key]);
      expect((await client.delete(keys + "/" + key.id, { headers: await proof(client) })).status()).toBe(204);
      expect((await request.get("/api/session")).status()).toBe(200);
    });
  } finally { await other.close(); }
});

// 以设置页给出的 Base32 密钥模拟标准验证器，不依赖 Core 的验证实现。
function authenticator(secret: string, step: number) {
  if (!/^[A-Z2-7]{32}$/.test(secret)) throw new Error("Unexpected TOTP secret format.");
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = Array.from(secret, c => alphabet.indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g)!.map(byte => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", key).update(counter).digest();
  const value = digest.readUInt32BE(digest[19] & 15) & 0x7fffffff;
  return String(value % 1_000_000).padStart(6, "0");
}

test("enrolls TOTP, rejects expired and replayed credentials, respects remember and disables with recovery", async ({ page, context }) => {
  test.setTimeout(90_000);
  const account = user();
  const client = page.request;
  const setup = page.getByRole("region", { name: "Two-factor authentication" });
  const secretField = setup.locator('input[type="password"]');
  const code = setup.locator('input[autocomplete="one-time-code"]');
  const submitSetup = () => setup.locator('button[type="submit"]').click();
  const challenge = async (remember: boolean) => {
    await page.goto("/login");
    await page.locator("#login-login").fill(account.login);
    await page.locator("#login-password").fill(account.password);
    await page.getByRole("checkbox", { name: "Keep me signed in for 30 days" }).setChecked(remember);
    await submit(page, "login", "login-password", 202);
    await expect(page.locator("#two-factor-code")).toBeEnabled();
    expect((await client.get("/api/session")).status()).toBe(401);
    const pending = await page.evaluate(() => JSON.parse(sessionStorage.getItem("opengit:two-factor-challenge") ?? "null"));
    expect(pending?.remember).toBe(remember);
    expect(typeof pending?.challenge).toBe("string");
    return pending.challenge as string;
  };
  const verify = async (value: string, status: number) => {
    await page.locator("#two-factor-code").fill(value);
    await submit(page, "two-factor", "two-factor-code", status);
    if (status !== 200) {
      await expect(page.locator("form").getByRole("alert")).toHaveText("The authentication code was rejected.");
      await expect(page.locator("#two-factor-code")).toHaveValue("");
      expect((await client.get("/api/session")).status()).toBe(401);
      return;
    }
    await expect(page.getByRole("region", { name: "Home summary" })).toContainText(account.login);
    expect(await page.evaluate(() => sessionStorage.getItem("opengit:two-factor-challenge") === null)).toBe(true);
  };
  const expiry = async () => (await context.cookies()).find(cookie => cookie.name === "__Host-opengit_session")?.expires;
  expect((await post(client, "register", account)).status()).toBe(201);
  await page.goto("/account/security");
  await secretField.fill(account.password);
  await submitSetup();
  await expect(setup.locator("code")).toBeVisible();
  const secret = await setup.locator("code").innerText();
  const step = Math.floor(Date.now() / 30_000);
  const enrollment = authenticator(secret, step);
  await code.fill(enrollment);
  await submitSetup();
  await expect(setup.locator("pre")).toBeVisible();
  const recovery = (await setup.locator("pre").innerText()).trim().split("\n");
  expect(new Set(recovery).size).toBe(10);
  expect(recovery.every(value => /^(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/.test(value))).toBe(true);
  expect((await setup.innerText()).includes(secret)).toBe(false);
  await expect(secretField).toHaveValue("");
  await expect(code).toHaveValue("");
  await page.reload();
  await expect(setup.getByRole("status")).toContainText("10 recovery codes remain");
  await expect(setup.locator("pre")).toHaveCount(0);
  expect((await post(client, "logout", {})).status()).toBe(204);
  const stale = await challenge(false);
  const core = openGitClient();
  const owner = readFileSync(env.OPENGIT_TEST_TOKEN_FILE!, "utf8").trim();
  await core.setDisabled(owner, { login: account.login, disabled: true });
  await core.setDisabled(owner, { login: account.login, disabled: false });
  expect((await post(client, "two-factor", { challenge: stale, code: recovery[0] })).status()).toBe(401);
  const pending = await challenge(false);
  await command(client, "expire-action", { account: account.login, kind: "challenge" });
  expect((await post(client, "two-factor", { challenge: pending, code: recovery[0] })).status()).toBe(401);
  const current = await challenge(false);
  await verify(enrollment, 400);
  await verify(authenticator(secret, step + 1), 200);
  expect(await expiry()).toBe(-1);
  expect((await post(client, "logout", {})).status()).toBe(204);
  expect((await post(client, "two-factor", { challenge: current, code: recovery[0] })).status()).toBe(401);
  await challenge(true);
  await verify(recovery[0], 200);
  expect(await expiry()).toBeGreaterThan(Date.now() / 1000 + 29 * 86400);
  expect((await (await client.get("/api/account/two-factor")).json()).data.recoveryCodesRemaining).toBe("9");
  expect((await post(client, "logout", {})).status()).toBe(204);
  await challenge(false);
  await verify(recovery[0], 400);
  await verify(recovery[1], 200);
  const issued = await core.beginPasswordLogin({ login: account.login, password: account.password });
  expect(typeof issued.challenge).toBe("string");
  const next = password();
  expect((await post(client, "password", { currentPassword: account.password, password: next })).status()).toBe(204);
  account.password = next;
  expect((await post(client, "two-factor", { challenge: issued.challenge, code: recovery[2] })).status()).toBe(401);
  await challenge(false);
  await verify(recovery[3], 200);
  await page.goto("/account/security");
  await expect(setup.getByRole("status")).toContainText("7 recovery codes remain");
  await secretField.fill(account.password);
  await code.fill(recovery[2]);
  await submitSetup();
  await expect(setup.getByRole("status")).toHaveText("Protect this account with a TOTP authenticator.");
  await expect(secretField).toHaveValue("");
  expect((await post(client, "logout", {})).status()).toBe(204);
  // 重启后仍应处于已关闭状态，并进入独立的账号限频窗口。
  await command(client, "restart-opengit", {});
  expect((await post(client, "login", { login: account.login, password: account.password })).status()).toBe(200);
});

test("allows anonymous HTTPS clone and fetch only while public and rejects anonymous push", async ({ page, request }) => {
  test.setTimeout(60_000);
  await adminLogin(request);
  const name = user().login;
  const endpoint = "/api/repos/alice/" + name;
  const remote = env.OPENGIT_GIT_HTTP_ORIGIN + "/alice/" + name + ".git";
  const created = await request.post("/api/repos", {
    headers: await proof(request), data: { owner: "alice", name, branch: "main", description: "Public access control", public: true, readme: true },
  });
  expect(created.status()).toBe(201);
  const repository = (await created.json()).data.repository;
  const git = (...args: string[]) => promisify(execFile)("git", ["-c", "http.followRedirects=false", ...args], {
    cwd: env.OPENGIT_TEST_SSH_DIRECTORY, timeout: 15_000,
    env: { PATH: env.PATH, NODE_ENV: env.NODE_ENV, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0",
      GIT_SSL_CAINFO: env.OPENGIT_GRPC_CA_FILE, HOME: env.OPENGIT_TEST_SSH_DIRECTORY },
  });
  const discover = async (service: string) => (await page.request.get(remote + "/info/refs?service=" + service)).status();
  await page.goto("/alice/" + name);
  await expect(page).toHaveURL(/\/login$/);
  expect((await page.request.get(endpoint)).status()).toBe(401);
  expect(await discover("git-upload-pack")).toBe(200);
  await git("clone", "--no-checkout", "--branch", "main", remote, name);
  await git("-C", name, "fetch", "origin");
  const head = (await git("-C", name, "rev-parse", "HEAD")).stdout.trim();
  expect(head).toMatch(/^[a-f0-9]{40}$/);
  expect(await discover("git-receive-pack")).toBe(401);
  await expect(git("-C", name, "push", "origin", "HEAD:refs/heads/unauthorized")).rejects.toMatchObject({ code: 128 });
  const refs = (await git("ls-remote", "--heads", remote)).stdout.trim();
  expect(refs).toBe(head + "\trefs/heads/main");
  const privatized = await request.patch(endpoint, { headers: await proof(request), data: { version: repository.version, public: false } });
  expect(privatized.status()).toBe(200);
  expect(await discover("git-upload-pack")).toBe(401);
  await expect(git("-C", name, "fetch", "origin")).rejects.toMatchObject({ code: 128 });
  expect((await page.request.get(endpoint)).status()).toBe(401);
});
