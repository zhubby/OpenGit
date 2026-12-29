/**
 * [INPUT]: 已授权集群入口、英语浏览器、0600 临时管理员令牌、CLI 与可选升级前会话。
 * [OUTPUT]: 脱敏 Admin 集群验收报告、三视口截图、管理员导航与审计翻页完成确认及带账号邮箱的临时普通账号禁用回读。
 * [POS]: 常驻环境的非破坏性验收，不修改既有用户权限、仓库或全局事件状态。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, stat, mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { chromium, expect } from "@playwright/test";

const run = promisify(execFile);
const origin = process.env.OPENGIT_TEST_URL;
assert(origin && new URL(origin).protocol === "https:", "An explicit HTTPS deployment origin is required.");
const tokenFile = process.env.OPENGIT_TEST_TOKEN_FILE;
assert(tokenFile && ((await stat(tokenFile)).mode & 0o077) === 0, "A private temporary token file is required.");
const token = (await readFile(tokenFile, "utf8")).trim();
const cli = process.env.OPENGIT_ADMIN_CLI ?? path.join(homedir(), ".config/opengit-k8s/10.169.1.237/og");
const reportDir = path.resolve(process.env.OPENGIT_ADMIN_REPORT_DIR ?? `playwright-report/cluster-admin-${Date.now()}`);
await mkdir(reportDir, { recursive: true });
const report = { startedAt: new Date().toISOString(), status: "running", checks: [], cleanup: false };
let browser;
const contexts = [];
let createdLogin;
const cliJson = async args => {
  try { return JSON.parse((await run(cli, [...args, "--json"], { timeout: 30000 })).stdout); }
  catch { throw new Error("The cluster CLI operation failed."); }
};
async function csrf(context) {
  const response = await context.request.get("/api/auth/csrf");
  assert.equal(response.status(), 200);
  return { origin, "x-csrf-token": (await response.json()).data.token };
}
async function check(name, action) { await action(); report.checks.push({ name, passed: true }); }
async function publicJson(response, expected = 200) {
  assert.equal(response.status(), expected);
  assert.match(response.headers()["cache-control"], /no-store/);
  const value = await response.json();
  assert(!JSON.stringify(value).includes(token), "A response exposed a credential.");
  assert(!JSON.stringify(value).match(/og_[0-9a-f]{64}/), "A response exposed a credential.");
  return value;
}
try {
  browser = await chromium.launch();
  const anonymous = await browser.newContext({ locale: "en", baseURL: origin }); contexts.push(anonymous);
  await check("anonymous denial and readiness", async () => {
    assert.equal((await anonymous.request.get("/api/ready")).status(), 200);
    for (const url of ["/api/admin/health", "/api/admin/audit"]) await publicJson(await anonymous.request.get(url), 401);
    for (const url of ["/admin/health", "/account/audit"]) {
      const response = await anonymous.request.get(url, { maxRedirects: 0 });
      assert([303, 307].includes(response.status()));
      assert.equal(new URL(response.headers().location, origin).pathname, "/login");
    }
  });
  const admin = await browser.newContext({ locale: "en", baseURL: origin, ...(process.env.OPENGIT_ADMIN_STORAGE_STATE ? { storageState: process.env.OPENGIT_ADMIN_STORAGE_STATE } : {}) }); contexts.push(admin);
  if (process.env.OPENGIT_ADMIN_STORAGE_STATE) {
    await check("predeployment administrator session preserved", async () => { await publicJson(await admin.request.get("/api/admin/health")); });
  } else {
    const response = await admin.request.post("/api/auth/session", { headers: await csrf(admin), data: { token } });
    assert.equal((await publicJson(response)).data.admin, true);
  }
  await check("genuine health and audit projections", async () => {
    const health = (await publicJson(await admin.request.get("/api/admin/health"))).data;
    const stats = await cliJson(["admin", "stats"]);
    for (const key of ["version", "database", "users", "repositories"]) assert.equal(health[key], String(stats[key]));
    assert.equal(health.schemaVersion, String(stats.schema_version ?? stats.schemaVersion));
    assert.equal(health.ready, true);
    assert.equal(health.compatible, true);
    assert(Number.isFinite(Date.parse(health.sampledAt)));
    const page = (await publicJson(await admin.request.get("/api/admin/audit?limit=2"))).data;
    assert.equal(page.events.length, 2);
    assert.equal(page.nextCursor, page.events[1].id);
    const next = (await publicJson(await admin.request.get(`/api/admin/audit?limit=2&after=${page.nextCursor}`))).data;
    assert(BigInt(next.events[0].id) > BigInt(page.nextCursor));
    for (const event of [...page.events, ...next.events]) assert.deepEqual(Object.keys(event).sort(), ["id", "repo", "actor", "action", "number", "created"].sort());
    for (const url of ["/api/admin/health?role=admin", "/api/admin/audit?after=-1", "/api/admin/audit?limit=101"]) await publicJson(await admin.request.get(url), 400);
    report.health = { version: health.version, database: health.database, schemaVersion: health.schemaVersion, sampledAt: health.sampledAt };
  });
  for (const width of [1440, 390, 320]) await check(`administrator browser ${width}px`, async () => {
    const page = await admin.newPage();
    try {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await page.goto("/");
      await page.locator("summary[aria-label$=\" account\"]").click();
      await page.getByRole("menuitem", { name: "Admin", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Health", exact: true })).toBeVisible();
      await expect(page.getByText("ADMIN SESSION · LIVE", { exact: true })).toBeVisible();
      await expect(page.getByLabel("Admin demo role")).toHaveCount(0);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: path.join(reportDir, `health-${width}.png`), fullPage: true });
      await page.locator("summary[aria-label$=\" account\"]").click();
      await page.getByRole("menuitem", { name: "Personal settings", exact: true }).click();
      await page.getByRole("link", { name: "Audit log", exact: true }).click();
      const region = page.getByRole("region", { name: "Audit events", exact: true });
      await expect(region).toBeVisible();
      const ids = await region.locator("article").evaluateAll(rows => rows.map(row => row.getAttribute("data-event-id")));
      await page.getByRole("link", { name: "Next audit page", exact: true }).click();
      await expect.poll(async () => {
        const next = await region.locator("article").evaluateAll(rows => rows.map(row => row.getAttribute("data-event-id")));
        return next.length > 0 && !next.some(id => ids.includes(id));
      }).toBe(true);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: path.join(reportDir, `audit-${width}.png`), fullPage: true });
    } finally { await page.close(); }
  });
  const member = await browser.newContext({ locale: "en", baseURL: origin }); contexts.push(member);
  await check("ordinary account menu and direct access denial", async () => {
    const login = `admin-accept-${crypto.randomUUID().slice(0, 12)}`;
    const existing = await cliJson(["admin", "users", "--query", login]);
    assert.equal((Array.isArray(existing) ? existing : existing.users).length, 0);
    createdLogin = login;
    const registered = await member.request.post("/api/auth/register", { headers: await csrf(member), data: { login, email: `${login}@example.test`, password: `${crypto.randomUUID()}-temporary` } });
    assert.equal((await publicJson(registered, 201)).data.admin, false);
    for (const url of ["/api/admin/health", "/api/admin/audit"]) await publicJson(await member.request.get(url), 403);
    for (const url of ["/admin/health", "/account/audit"]) assert.equal((await member.request.get(url)).status(), 404);
    const page = await member.newPage();
    await page.goto("/");
    await page.locator("summary[aria-label$=\" account\"]").click();
    await expect(page.getByRole("menuitem", { name: "Admin", exact: true })).toHaveCount(0);
    await page.locator("summary[aria-label$=' account']").click();
    await expect(page.getByRole("menuitem", { name: "Audit log", exact: true })).toHaveCount(0);
    await page.close();
  });
  report.status = "passed";
} catch {
  report.status = "failed";
  report.error = "Cluster Admin acceptance failed. Inspect the passed check names and rerun after diagnosis.";
  process.exitCode = 1;
} finally {
  const errors = [];
  for (const context of contexts) {
    try { const response = await context.request.post("/api/auth/logout", { headers: await csrf(context) }); assert([204, 401].includes(response.status())); }
    catch { errors.push("Web session cleanup failed."); }
    try { await context.close(); } catch { errors.push("Browser context cleanup failed."); }
  }
  if (createdLogin) {
    try {
      await cliJson(["admin", "disable", createdLogin, "--yes"]);
      const users = await cliJson(["admin", "users", "--query", createdLogin]);
      assert((Array.isArray(users) ? users : users.users).some(user => user.login === createdLogin && user.disabled === true));
      report.temporaryAccount = { login: createdLogin, disabled: true, tokensRevokedByDisable: true, recordRetained: true };
    } catch { errors.push("Temporary account cleanup failed."); }
  }
  try { await browser?.close(); } catch { errors.push("Browser cleanup failed."); }
  report.cleanup = errors.length === 0;
  if (errors.length) { report.cleanupErrors = errors; report.status = "failed"; process.exitCode = 1; }
  report.completedAt = new Date().toISOString();
  report.boundaries = ["No global fault injection or existing account permission changes.", "The caller must revoke its temporary administrator token."];
  await writeFile(path.join(reportDir, "summary.json"), JSON.stringify(report, null, 2));
  console.log(`Admin cluster acceptance ${report.status}. Report ${reportDir}`);
}
