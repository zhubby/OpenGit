/**
 * [INPUT]: 授权的 HTTPS 入口、0600 临时管理员令牌、管理员 CLI 和可选升级前会话。
 * [OUTPUT]: 数据格式核对、双语、个人资料与自定义语言下拉与自动保存、账号隔离、真实字体与响应式验收报告，及两个带账号邮箱的自建账号的禁用回读。
 * [POS]: 常驻集群非破坏性验收，不修改既有账号语言、仓库或全局运行状态。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, stat, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, expect } from "@playwright/test";

process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = "1";
const run = promisify(execFile);
const origin = process.env.OPENGIT_TEST_URL;
assert(origin && new URL(origin).protocol === "https:", "An explicit HTTPS deployment origin is required.");
const tokenFile = process.env.OPENGIT_TEST_TOKEN_FILE;
assert(tokenFile && ((await stat(tokenFile)).mode & 0o077) === 0, "A private temporary administrator token file is required.");
const token = (await readFile(tokenFile, "utf8")).trim();
assert(token, "The temporary token file is empty.");
const cli = process.env.OPENGIT_ADMIN_CLI;
assert(cli && path.isAbsolute(cli), "An explicit absolute administrator CLI path is required.");
const reportDir = path.resolve(process.env.OPENGIT_I18N_REPORT_DIR ?? `playwright-report/cluster-i18n-${Date.now()}`);
await mkdir(reportDir, { recursive: true });
const report = { startedAt: new Date().toISOString(), status: "running", checks: [], cleanup: false };
const contexts = [];
const accounts = [];
let browser;
let activeCheck = "initialization";
const cliJson = async args => {
  try { return JSON.parse((await run(cli, [...args, "--json"], { timeout: 30_000 })).stdout); }
  catch { throw new Error("The cluster administrator CLI operation failed."); }
};
const userList = result => Array.isArray(result) ? result : result.users;
async function context(locale = "en", options = {}) {
  const value = await browser.newContext({ baseURL: origin, locale, ...options });
  contexts.push(value);
  return value;
}
async function csrf(value) {
  const response = await value.request.get("/api/auth/csrf");
  assert.equal(response.status(), 200);
  return { origin, "x-csrf-token": (await response.json()).data.token };
}
async function json(response, status = 200) {
  assert.equal(response.status(), status);
  assert.match(response.headers()["cache-control"], /no-store/);
  const value = await response.json();
  assert(!JSON.stringify(value).includes(token), "A response exposed an administrator credential.");
  assert(!/og_[0-9a-f]{64}/.test(JSON.stringify(value)), "A response exposed a credential.");
  return value;
}
async function auth(value, route, data) {
  return value.request.post(`/api/auth/${route}`, { headers: await csrf(value), data });
}
async function preferences(value, language) {
  const response = await value.request.get("/api/account/preferences", { headers: language ? { "accept-language": language } : {} });
  return (await json(response)).data;
}
async function save(value, language) {
  const response = await value.request.patch("/api/account/preferences", { headers: await csrf(value), data: { language } });
  assert.equal((await json(response)).data.language, language);
}
async function check(name, action) {
  activeCheck = name;
  await action();
  report.checks.push({ name, passed: true });
}
async function login(value, account) {
  assert.equal((await auth(value, "login", { login: account.login, password: account.password })).status(), 200);
  account.sessions.push(value);
}

try {
  browser = await chromium.launch();
  const admin = await context("en", process.env.OPENGIT_ADMIN_STORAGE_STATE ? { storageState: process.env.OPENGIT_ADMIN_STORAGE_STATE } : {});
  await check(process.env.OPENGIT_ADMIN_STORAGE_STATE ? "predeployment administrator session preserved" : "temporary administrator session", async () => {
    if (!process.env.OPENGIT_ADMIN_STORAGE_STATE) assert.equal((await json(await auth(admin, "session", { token }))).data.admin, true);
    const health = (await json(await admin.request.get("/api/admin/health"))).data;
    assert.equal(health.ready, true);
    const stats = await cliJson(["admin", "stats"]);
    assert.equal(health.schemaVersion, String(stats.schema_version ?? stats.schemaVersion));
    report.deployment = { version: health.version, database: health.database, schemaVersion: health.schemaVersion };
  });

  for (const locale of ["en", "zh-CN"]) await check(`anonymous initial HTML ${locale}`, async () => {
    const anonymous = await context(locale);
    const response = await anonymous.request.get("/login", { headers: { "accept-language": locale } });
    assert.equal(response.status(), 200);
    const html = await response.text();
    assert(html.includes(`<html lang="${locale}"`));
    assert(html.includes(locale === "en" ? "Open a session" : "登录 OpenGit"));
    assert(html.includes(locale === "en" ? "<title>OpenGit session · OpenGit</title>" : "<title>OpenGit 登录 · OpenGit</title>"));
    assert.equal((await anonymous.request.get("/api/account/preferences")).status(), 401);
  });

  await check("create exactly two ordinary disposable accounts", async () => {
    for (let index = 0; index < 2; index++) {
      const value = await context("en");
      const account = { login: `i18n-accept-${randomUUID().slice(0, 12)}`, password: `${randomUUID()}-temporary`, sessions: [value], primary: value };
      assert.equal(userList(await cliJson(["admin", "users", "--query", account.login])).length, 0);
      accounts.push(account);
      const created = (await json(await auth(value, "register", { login: account.login, email: `${account.login}@example.test`, password: account.password }), 201)).data;
      assert.equal(created.admin, false);
      assert.equal((await preferences(value)).language, "auto");
    }
  });
  const [first, second] = accounts;
  await check("ordinary account admin menu and direct API denial", async () => {
    for (const account of accounts) {
      for (const route of ["/api/admin/health", "/api/admin/audit"]) await json(await account.primary.request.get(route), 403);
      const page = await account.primary.newPage();
      try {
        await page.goto("/");
        await expect(page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: "Admin", exact: true })).toHaveCount(0);
        await page.locator("summary[aria-label$=' account']").click();
        await expect(page.getByRole("menuitem", { name: "Admin", exact: true })).toHaveCount(0);
        await expect(page.getByRole("menuitem", { name: "Audit log", exact: true })).toHaveCount(0);
        await expect(page.getByRole("menuitem", { name: "Personal settings", exact: true })).toBeVisible();
      } finally { await page.close(); }
    }
  });
  await check("CSRF and bounded strict preference JSON", async () => {
    const value = first.primary;
    const headers = await csrf(value);
    assert.equal((await value.request.patch("/api/account/preferences", { headers: { origin }, data: { language: "en" } })).status(), 403);
    assert.equal((await value.request.patch("/api/account/preferences", { headers: { ...headers, origin: "https://invalid.example" }, data: { language: "en" } })).status(), 403);
    for (const data of [{ language: "zh-TW" }, { language: "" }, { language: "en", login: second.login }]) {
      assert.equal((await value.request.patch("/api/account/preferences", { headers, data })).status(), 400);
    }
    assert.equal((await value.request.patch("/api/account/preferences", { headers, data: { language: "x".repeat(600) } })).status(), 413);
    assert.equal((await preferences(value)).language, "auto");
  });

  await check("real form persists Chinese with URL and account isolation", async () => {
    const page = await first.primary.newPage();
    try {
      await page.goto("/account/interface?from=cluster#language");
      await page.getByRole("combobox", { name: "Language", exact: true }).click();
      await page.getByRole("option", { name: "简体中文", exact: true }).click();
      await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
      await expect(page.getByRole("heading", { name: "界面偏好", exact: true })).toBeVisible();
      assert.equal(new URL(page.url()).pathname + new URL(page.url()).search + new URL(page.url()).hash, "/account/interface?from=cluster#language");
      await page.reload();
      await expect(page.locator("#language").getByRole("combobox")).toHaveText("简体中文");
      assert.equal((await preferences(second.primary)).language, "auto");
      const independent = await context("en");
      await login(independent, first);
      const other = await independent.newPage();
      try {
        await other.goto("/account/interface");
        await expect(other.locator("html")).toHaveAttribute("lang", "zh-CN");
        await expect(other.locator("#language").getByRole("combobox")).toHaveText("简体中文");
      } finally { await other.close(); }
      assert.equal((await auth(first.primary, "logout", {})).status(), 204);
      await login(first.primary, first);
      assert.equal((await preferences(first.primary)).language, "zh-CN");
    } finally { await page.close(); }
  });
  await check("automatic language follows each browser and explicit English wins", async () => {
    await save(first.primary, "auto");
    for (const locale of ["en", "zh-CN"]) {
      const value = await context(locale);
      await login(value, first);
      const page = await value.newPage();
      try {
        await page.goto("/account/interface");
        await expect(page.locator("html")).toHaveAttribute("lang", locale);
        await expect(page.locator("#language").getByRole("combobox")).toHaveText(locale === "en" ? "Follow browser" : "跟随浏览器");
      } finally { await page.close(); }
    }
    await save(first.primary, "en");
    assert.equal((await preferences(first.primary, "zh-CN")).resolvedLanguage, "en");
    assert.equal((await preferences(second.primary)).language, "auto");
  });
  for (const width of [1440, 390, 320]) await check(`Chinese settings browser ${width}px`, async () => {
    await save(first.primary, "zh-CN");
    const page = await first.primary.newPage();
    try {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await page.goto("/account/preferences");
      await expect(page.getByRole("heading", { name: "个人资料", exact: true })).toBeVisible();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: path.join(reportDir, `settings-${width}.png`), fullPage: true });
    } finally { await page.close(); }
  });

  await check("real login remains editable during delayed font download and swaps correctly", async () => {
    const value = await context("en");
    const page = await value.newPage();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let requests = 0;
    await page.route("**/*.woff2", async route => { requests++; await gate; await route.continue(); });
    try {
      await page.goto("/login", { waitUntil: "domcontentloaded" });
      const username = page.getByLabel("Username or email", { exact: true });
      await expect(username).toBeEditable();
      await username.fill("font-download-check");
      await expect(username).toHaveValue("font-download-check");
      await expect.poll(() => requests).toBeGreaterThan(0);
      assert.equal(await page.locator('link[rel="preload"][as="font"]').count(), 0);
      assert.equal(await page.evaluate(() => Array.from(document.fonts).filter(font => font.family.includes("OpenGit Fusion") && font.status === "loaded").length), 0);
      await page.screenshot({ path: path.join(reportDir, "login-font-fallback.png"), fullPage: true });
      release();
      const metrics = await page.evaluate(async () => {
        await Promise.all([document.fonts.load('12px "OpenGit Fusion UI"', "OpenGit 中文"), document.fonts.load('12px "OpenGit Fusion Mono"', "Wi中文ＡＢ")]);
        await document.fonts.ready;
        const canvas = document.createElement("canvas");
        const draw = canvas.getContext("2d");
        draw.font = '12px "OpenGit Fusion Mono"';
        return { loaded: Array.from(document.fonts).filter(font => font.status === "loaded").map(font => font.family), widths: ["W", "i", "0", "中", "文", "Ａ"].map(text => draw.measureText(text).width) };
      });
      assert(metrics.loaded.some(family => family.includes("UI")) && metrics.loaded.some(family => family.includes("Mono")));
      for (const width of metrics.widths.slice(0, 3)) assert(Math.abs(width - 6) < 0.05);
      for (const width of metrics.widths.slice(3)) assert(Math.abs(width - 12) < 0.05);
      report.fonts = { requests, widths: metrics.widths, preload: false };
      await page.screenshot({ path: path.join(reportDir, "login-font-loaded.png"), fullPage: true });
    } finally { release(); await page.close(); }
  });
  report.status = "passed";
} catch {
  report.status = "failed";
  report.error = `Cluster language acceptance failed at ${activeCheck}. Inspect completed check names and rerun after diagnosis.`;
  process.exitCode = 1;
} finally {
  const errors = [];
  const cleanedAccounts = [];
  for (const account of accounts) {
    try {
      const existing = userList(await cliJson(["admin", "users", "--query", account.login])).find(user => user.login === account.login);
      if (existing) {
        await cliJson(["admin", "disable", account.login, "--yes"]);
        const user = userList(await cliJson(["admin", "users", "--query", account.login])).find(user => user.login === account.login);
        assert.equal(user?.disabled, true);
        for (const value of new Set(account.sessions)) assert.equal((await value.request.get("/api/account/preferences")).status(), 401);
        cleanedAccounts.push({ login: account.login, disabled: true, liveSessionsRejected: true, tokensRevokedByDisable: true, recordRetained: true });
      }
    } catch { errors.push("An owned temporary account could not be disabled or its sessions remained valid."); }
  }
  for (const value of contexts) {
    try { const response = await auth(value, "logout", {}); assert([204, 401].includes(response.status())); }
    catch { errors.push("Web session cleanup failed."); }
    try { await value.close(); } catch { errors.push("Browser context cleanup failed."); }
  }
  try { await browser?.close(); } catch { errors.push("Browser cleanup failed."); }
  report.temporaryAccounts = cleanedAccounts;
  report.cleanup = errors.length === 0;
  if (errors.length) { report.cleanupErrors = errors; report.status = "failed"; process.exitCode = 1; }
  report.completedAt = new Date().toISOString();
  report.boundaries = ["Only two newly registered temporary account preferences were changed.", "No existing repository, account language or cluster fault was modified.", "The caller must revoke its temporary administrator token."];
  await writeFile(path.join(reportDir, "summary.json"), JSON.stringify(report, null, 2));
  console.log(`Language cluster acceptance ${report.status}. Report ${reportDir}`);
}
