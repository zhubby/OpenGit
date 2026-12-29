/**
 * [INPUT]: 授权集群 HTTPS、0600 临时管理员令牌、管理员 CLI、TLS gRPC 及可选升级前会话。
 * [OUTPUT]: 短路由下带邮箱注册、仓库、Issue 富文本建单与下拉指派、独立 MR 与发布表单、仓库设置中的访问权限、组织设置的独立通知页、成员检索与默认角色弹窗、保存反馈、Release 双语验收及可回读清理报告，连续写入先确认页面更新。
 * [POS]: 常驻集群受控业务验收，只操作本脚本独有资源，不改变既有账号或全局故障状态。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, stat, lstat, mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { chromium, expect } from "@playwright/test";
import { clusterRpc, json, mutate, session, preference } from "./workflows-cluster-support.mjs";

const run = promisify(execFile);
const rawOrigin = process.env.OPENGIT_TEST_URL;
assert(rawOrigin, "An explicit deployment HTTPS origin is required.");
const url = new URL(rawOrigin);
assert(url.protocol === "https:" && url.pathname === "/" && !url.username && !url.password && !url.search && !url.hash, "Expected a clean HTTPS deployment origin.");
const origin = url.origin;
const tokenFile = process.env.OPENGIT_TEST_TOKEN_FILE;
assert(tokenFile && (await lstat(tokenFile)).isFile() && ((await stat(tokenFile)).mode & 0o077) === 0, "A private temporary administrator token file is required.");
const adminToken = (await readFile(tokenFile, "utf8")).trim(); assert(adminToken, "The administrator token file is empty.");
const cli = process.env.OPENGIT_ADMIN_CLI ?? path.join(homedir(), ".config/opengit-k8s/10.169.1.237/og");
assert(path.isAbsolute(cli), "The administrator CLI path must be absolute.");
const reportDirectory = path.resolve(process.env.OPENGIT_WORKFLOWS_REPORT_DIR ?? `playwright-report/cluster-workflows-${Date.now()}`);
await mkdir(reportDirectory, { recursive: true });
const report = { startedAt: new Date().toISOString(), status: "running", checks: [], cleanup: false };
const accounts = []; const contexts = []; const repositories = []; const organizations = [];
let browser; let rpc; let activeCheck = "initialization";
const unique = prefix => `${prefix}-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const cliJson = async args => { try { return JSON.parse((await run(cli, [...args, "--json"], { timeout: 30_000, maxBuffer: 1024 * 1024 })).stdout); } catch { throw new Error("A cluster administrator CLI operation failed."); } };
async function check(name, action) { activeCheck = name; await action(); report.checks.push({ name, passed: true }); }
async function context(locale = "en", extra = {}) { const value = await browser.newContext({ baseURL: origin, locale, ...extra }); contexts.push({ value, preserve: false }); return value; }
async function createAccount() {
  const login = unique("workflow");
  const users = await cliJson(["admin", "users", "--query", login]); assert.equal((Array.isArray(users) ? users : users.users).length, 0);
  const account = { login, token: "", id: "", primary: null }; accounts.push(account);
  const credential = await rpc.call("Register", { login, email: `${login}@example.test`, password: `${randomUUID()}-temporary` });
  account.token = credential.token; account.id = credential.id; assert(account.token && account.id);
  assert.equal((await rpc.call("Profile", {}, account.token)).admin, false);
  account.primary = await context(); assert.equal((await session(account.primary, origin, account.token)).admin, false); return account;
}
async function repositoryGone(account, repo) {
  try { await rpc.call("GetRepository", { repo }, account.token); return false; }
  catch (error) { return error.code === 5; }
}
async function noOverflow(page) { assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "The workflow page overflowed its viewport."); }

try {
  browser = await chromium.launch(); rpc = await clusterRpc();
  const admin = await context("en", process.env.OPENGIT_ADMIN_STORAGE_STATE ? { storageState: process.env.OPENGIT_ADMIN_STORAGE_STATE } : {});
  if (process.env.OPENGIT_ADMIN_STORAGE_STATE) contexts.find(entry => entry.value === admin).preserve = true;
  await check("deployment health and prior administrator session", async () => {
    if (!process.env.OPENGIT_ADMIN_STORAGE_STATE) assert.equal((await session(admin, origin, adminToken)).admin, true);
    const health = (await json(await admin.request.get("/api/admin/health"))).data; assert(health.ready && health.compatible);
    const stats = await cliJson(["admin", "stats"]); assert.equal(health.database, String(stats.database)); assert.equal(health.schemaVersion, String(stats.schema_version ?? stats.schemaVersion));
    report.deployment = { version: health.version, database: health.database, schemaVersion: health.schemaVersion, priorSessionPreserved: Boolean(process.env.OPENGIT_ADMIN_STORAGE_STATE) };
  });
  let owner; let reviewer; let repo; let repoName; let issueNumber; let mrNumber;
  await check("two private ordinary identities and instance admin denial", async () => {
    owner = await createAccount(); reviewer = await createAccount();
    for (const account of accounts) assert.equal((await account.primary.request.get("/api/admin/health")).status(), 403);
  });
  await check("browser creates a real personal repository with README", async () => {
    repoName = unique("web-workflows"); repo = `${owner.login}/${repoName}`;
    const entry = { account: owner, repo, created: false }; repositories.push(entry);
    const page = await owner.primary.newPage();
    try {
      await page.goto("/new"); await page.getByLabel("Repository name", { exact: true }).fill(repoName); await page.getByLabel("Description", { exact: true }).fill("Owned temporary cluster workflow acceptance");
      await page.getByRole("button", { name: "Create repository", exact: true }).click(); await expect(page).toHaveURL(`/${repo}`); entry.created = true;
      const repository = await rpc.call("GetRepository", { repo }, owner.token); assert.equal(repository.owner, owner.login); assert.equal(repository.branch, "main");
      const readme = await rpc.call("ReadCode", { repo, action: "file", revision: "main", path: "README.md" }, owner.token); assert(Buffer.from(readme.data).length > 0);
    } finally { await page.close(); }
    assert.equal((await mutate(owner.primary, origin, `/api/repos/${repo}/access/collaborators`, { login: reviewer.login, role: "3" })).status(), 204);
  });
  await check("browser Issue create edit assign close and reopen", async () => {
    const page = await owner.primary.newPage();
    try {
      await page.goto(`/${repo}/issues/new`); await page.getByLabel("Title", { exact: true }).fill("集群真实 Issue 工作流"); await page.getByLabel("Description", { exact: true }).fill("Temporary deployment acceptance");
      await page.getByRole("button", { name: "Create issue", exact: true }).click(); await expect(page).toHaveURL(/\/issues\/\d+$/); issueNumber = new URL(page.url()).pathname.split("/").at(-1);
      await page.getByText("Edit issue", { exact: true }).click(); const editor = page.getByRole("form", { name: "Edit issue", exact: true }); await editor.getByLabel("Title", { exact: true }).fill("集群真实 Issue 工作流已编辑"); await editor.getByRole("button", { name: "Save changes", exact: true }).click(); await expect(page.locator("h1")).toContainText("已编辑");
      await page.getByText("Edit assignees", { exact: true }).click();
      const assignments = page.getByRole("form", { name: "Edit assignees", exact: true });
      await assignments.getByRole("combobox", { name: "Assignees", exact: true }).click();
      await assignments.getByLabel("Search Assignees", { exact: true }).fill(reviewer.login);
      await assignments.getByRole("option", { name: reviewer.login, exact: true }).click();
      await page.keyboard.press("Escape");
      await assignments.getByRole("button", { name: "Save changes", exact: true }).click();
      await expect.poll(async () => (await json(await owner.primary.request.get(`/api/repos/${repo}/issues/${issueNumber}`))).data.item.assignees).toEqual([reviewer.login]);
      await expect(page.locator("dd").filter({ hasText: reviewer.login })).toBeVisible();
      await page.getByRole("button", { name: "Close issue", exact: true }).click(); await expect(page.getByRole("button", { name: "Reopen issue", exact: true })).toBeVisible(); await page.getByRole("button", { name: "Reopen issue", exact: true }).click(); await expect(page.getByRole("button", { name: "Close issue", exact: true })).toBeVisible();
    } finally { await page.close(); }
  });
  await check("browser MR create diff reviewer approval and confirmed merge", async () => {
    const refs = await rpc.call("ReadCode", { repo, action: "refs" }, owner.token); const main = Buffer.from(refs.data).toString().split("\n").find(line => line.startsWith("refs/heads/main "))?.split(/\s+/)[1]; assert(main);
    await rpc.call("ChangeRef", { repo, name: "refs/heads/acceptance/workflow", target: main, expected: "" }, owner.token);
    await rpc.call("CommitFile", { repo, branch: "acceptance/workflow", path: "acceptance.txt", content: Buffer.from("Cluster real merge acceptance\n"), message: "Owned deployment acceptance", expected: main }, owner.token);
    const page = await owner.primary.newPage(); const reviewPage = await reviewer.primary.newPage();
    try {
      await page.goto(`/${repo}/pulls`); await page.getByRole("link", { name: "New MR", exact: true }).click();
      await expect(page).toHaveURL(`/${repo}/pulls/new`);
      await page.getByLabel("Title", { exact: true }).fill("Cluster real merge request");
      await page.getByRole("combobox", { name: "Source branch", exact: true }).click();
      await page.getByRole("option", { name: "acceptance/workflow", exact: true }).click();
      await page.getByRole("textbox", { name: "Description", exact: true }).fill("Temporary review workflow");
      await page.getByRole("button", { name: "Create merge request", exact: true }).click(); await expect(page).toHaveURL(/\/pulls\/\d+$/); mrNumber = new URL(page.url()).pathname.split("/").at(-1);
      await expect(page.getByRole("region", { name: "Diff for version 1", exact: true })).toContainText("Cluster real merge acceptance");
      await reviewPage.goto(`/${repo}/pulls/${mrNumber}`); await reviewPage.getByRole("combobox", { name: "Review decision", exact: true }).selectOption("approve"); await reviewPage.getByLabel("Review comment", { exact: true }).fill("Reviewed on deployment"); await reviewPage.getByRole("button", { name: "Submit review", exact: true }).click();
      await expect.poll(async () => (await json(await owner.primary.request.get(`/api/repos/${repo}/pulls/${mrNumber}`))).data.status.approvals).toBe("1");
      await page.reload(); await page.getByLabel("I confirm merging the displayed source and target commits.", { exact: true }).check(); await page.getByRole("button", { name: "Merge request", exact: true }).click(); await expect(page.getByRole("main").locator("p").filter({ hasText: /· MERGED/ }).first()).toBeVisible();
      const file = await rpc.call("ReadCode", { repo, action: "file", revision: "main", path: "acceptance.txt" }, owner.token); assert.equal(Buffer.from(file.data).toString(), "Cluster real merge acceptance\n");
    } finally { await page.close(); await reviewPage.close(); }
  });
  await check("browser member search, default role dialog and owner permission boundaries", async () => {
    const name = unique("workflow-org"); const entry = { account: owner, name, created: false }; organizations.push(entry); const page = await owner.primary.newPage();
    try {
      await page.goto("/organizations/new"); const create = page.getByRole("form", { name: "Create organization" }); await create.getByLabel("Organization name").fill(name); await create.getByLabel("Description").fill("Owned temporary organization without retained repositories"); await create.getByRole("button", { name: "Create organization" }).click(); await expect(page).toHaveURL(`/${name}`); entry.created = true;
      await expect(page.locator(`a[href="/${name}?tab=members"]`)).toHaveCount(0);
      await page.getByRole("region", { name: "Organization details" }).getByRole("link", { name: "Settings", exact: true }).click();
      const navigation = page.getByRole("navigation", { name: "Organization settings navigation" });
      const email = page.getByRole("checkbox", { name: /Email notifications for organization activity/ });
      await expect(navigation.getByRole("link", { name: "Organization details", exact: true })).toHaveAttribute("aria-current", "page");
      await expect(email).toHaveCount(0);
      const notifications = navigation.getByRole("link", { name: "Notifications", exact: true });
      await notifications.click();
      await expect(page).toHaveURL(`/${name}?tab=notifications`);
      await expect(notifications).toHaveAttribute("aria-current", "page");
      await expect(email).toBeEnabled();
      const membersLink = navigation.getByRole("link", { name: "Members", exact: true });
      await membersLink.click();
      await expect(page).toHaveURL(`/${name}?tab=members`);
      await expect(membersLink).toHaveAttribute("aria-current", "page");
      await expect(email).toHaveCount(0);
      const members = page.getByRole("region", { name: "Organization members" });
      await expect(members.locator("select, form")).toHaveCount(0);
      await expect(page.getByText(/Manage team|Teams and inheritance/i)).toHaveCount(0);
      await members.getByRole("button", { name: "Add member" }).click();
      const add = page.getByRole("dialog", { name: "Add member" });
      await add.getByRole("combobox", { name: "Username" }).fill(reviewer.login);
      await add.getByRole("option", { name: "@" + reviewer.login, exact: true }).click();
      await add.getByRole("button", { name: "Save changes" }).click();
      await expect(add).toHaveCount(0);
      await expect(page.locator('[data-notify="success"]')).toHaveText("Changes saved.");
      await expect(members).toContainText(reviewer.login);
      const policyButton = members.getByRole("button", { name: "Default repository role" });
      await policyButton.click();
      const policy = page.getByRole("dialog", { name: "Default repository role" });
      await policy.getByRole("combobox", { name: "Role" }).click();
      await policy.getByRole("option", { name: "read", exact: true }).click();
      await policy.getByRole("button", { name: "Save changes" }).click();
      await expect(policy).toHaveCount(0);
      await expect(policyButton).toContainText("read");
      const memberDetail = (await json(await reviewer.primary.request.get(`/api/orgs/${name}`))).data;
      assert.equal(memberDetail.canManage, false);
      assert.equal(memberDetail.role, "1");
      assert.equal((await reviewer.primary.request.get(`/api/orgs/${name}/members/candidates?q=rea`)).status(), 403);
      assert.equal((await mutate(reviewer.primary, origin, `/api/orgs/${name}/policy`, { role: "5" })).status(), 403);
      assert.equal((await mutate(owner.primary, origin, `/api/orgs/${name}/members`, { login: owner.login, role: "member" })).status(), 412);
    } finally { await page.close(); }
  });
  const bytes = Buffer.from("OpenGit 集群真实附件\n".repeat(1000)); const digest = createHash("sha256").update(bytes).digest("hex"); const tag = "acceptance/workflow-v1"; const filename = "集群验收 artifact.bin"; const releaseKey = Buffer.from(tag).toString("base64url");
  await check("real published Release attachment read and browser download", async () => {
    await rpc.call("CreateRelease", { repo, tag, target: "main", name: "Cluster workflow release", body: "Temporary release fixture", draft: true }, owner.token); await rpc.upload(owner.token, repo, tag, filename, bytes, digest); const draft = await rpc.call("GetRelease", { repo, tag }, owner.token); await rpc.call("UpdateRelease", { ...draft, draft: false }, owner.token);
    const page = await reviewer.primary.newPage();
    try {
      await page.goto(`/${repo}/releases/${tag}`); await expect(page.locator("h1")).toContainText("Cluster workflow release"); const downloadEvent = page.waitForEvent("download"); await page.getByRole("link", { name: "Download", exact: true }).click(); const download = await downloadEvent; assert.equal(download.suggestedFilename(), filename); assert.equal(await download.failure(), null); assert.deepEqual(await readFile(await download.path()), bytes);
      const detail = (await json(await reviewer.primary.request.get(`/api/repos/${repo}/releases/${releaseKey}`))).data.release; assert.equal(detail.assets[0].sha256, digest); report.release = { sha256: digest, size: bytes.length, bytesVerified: true };
    } finally { await page.close(); }
  });
  for (const language of ["en", "zh-CN"]) for (const width of [1440, 390, 320]) await check(`real workflows ${language} ${width}px`, async () => {
    await preference(owner.primary, origin, language); const page = await owner.primary.newPage(); await page.setViewportSize({ width, height: 900 });
    try {
      for (const [name, route] of [
        ["issue", `/${repo}/issues/${issueNumber}`],
        ["new-review", `/${repo}/pulls/new`],
        ["new-release", `/${repo}/releases/new`],
        ["review", `/${repo}/pulls/${mrNumber}`],
        ["access", `/${repo}/settings?tab=access`],
        ["organization-notifications", `/${organizations[0].name}?tab=notifications`],
        ["organization", `/${organizations[0].name}?tab=members`],
        ["release", `/${repo}/releases/${tag}`],
      ]) {
        await page.goto(route);
        await expect(page.locator("html")).toHaveAttribute("lang", language);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        if (name === "access") {
          const tab = page.getByRole("tab", { name: language === "en" ? "Access" : "访问权限", exact: true });
          await expect(tab).toHaveAttribute("aria-selected", "true");
        }
        await noOverflow(page);
        await page.screenshot({ path: path.join(reportDirectory, `${name}-${language}-${width}.png`), fullPage: true });
      }
    } finally { await page.close(); }
  });
  report.status = "passed";
} catch {
  report.status = "failed"; report.error = `Workflow acceptance failed at ${activeCheck}. Inspect the completed check names.`; process.exitCode = 1;
} finally {
  const errors = []; const cleanedRepositories = []; const cleanedOrganizations = []; const cleanedAccounts = [];
  for (const entry of repositories) {
    try {
      if (!entry.created && await repositoryGone(entry.account, entry.repo)) continue;
      await rpc.call("DeleteRepository", { repo: entry.repo }, entry.account.token); assert(await repositoryGone(entry.account, entry.repo));
      const list = await rpc.call("ListRepositories", { deleted: true, query: entry.repo.split("/")[1], limit: "200" }, entry.account.token); const deleted = list.repositories.find(item => `${item.owner}/${item.name}` === entry.repo); assert(deleted && BigInt(deleted.deleted) > 0);
      cleanedRepositories.push({ repo: entry.repo, softDeleted: true, readDenied: true, retentionDays: 7 });
    } catch { errors.push("An owned temporary repository could not be soft-deleted and verified."); }
  }
  for (const entry of organizations) {
    try { if (!entry.created) { const visible = await rpc.call("ListOrganizations", {}, entry.account.token); if (!visible.organizations.some(item => item.name === entry.name)) continue; } await rpc.call("DeleteOrganization", { name: entry.name }, entry.account.token); try { await rpc.call("ListMembers", { name: entry.name }, entry.account.token); throw new Error(); } catch (error) { assert.equal(error.code, 5); } cleanedOrganizations.push({ name: entry.name, removed: true }); }
    catch { errors.push("An owned temporary organization could not be removed."); }
  }
  for (const account of accounts) {
    let revoked = false; let disabled = false;
    if (!account.token) {
      try { const users = await cliJson(["admin", "users", "--query", account.login]); if (!(Array.isArray(users) ? users : users.users).some(user => user.login === account.login)) continue; }
      catch { errors.push("An uncertain temporary registration could not be inventoried."); }
    }
    try {
      assert(account.token && account.id, "Registration credential was not confirmed.");
      const tokens = await rpc.call("ListTokens", {}, account.token); for (const issued of tokens.tokens) if (issued.id !== account.id) await rpc.call("RevokeToken", { id: issued.id }, account.token);
      await rpc.call("RevokeToken", { id: account.id }, account.token); try { await rpc.call("Profile", {}, account.token); throw new Error(); } catch (error) { assert.equal(error.code, 16); } revoked = true;
    } catch { errors.push("An owned temporary account token could not be revoked and verified."); }
    try {
      await cliJson(["admin", "disable", account.login, "--yes"]); const users = await cliJson(["admin", "users", "--query", account.login]); assert((Array.isArray(users) ? users : users.users).some(user => user.login === account.login && user.disabled));
      for (const entry of contexts) if (entry.value === account.primary) assert.equal((await entry.value.request.get("/api/account/preferences")).status(), 401);
      disabled = true;
    } catch { errors.push("An owned temporary account could not be disabled or its sessions remained valid."); }
    cleanedAccounts.push({ login: account.login, tokensRevoked: revoked, disabled, recordRetained: true });
  }
  for (const entry of contexts) {
    try { if (!entry.preserve) { const response = await mutate(entry.value, origin, "/api/auth/logout", {}, "POST"); assert([204, 401].includes(response.status())); } await entry.value.close(); }
    catch { errors.push("An owned browser session could not be closed."); }
  }
  try { rpc?.close(); await browser?.close(); } catch { errors.push("Acceptance client cleanup failed."); }
  report.temporaryRepositories = cleanedRepositories; report.temporaryOrganizations = cleanedOrganizations; report.temporaryAccounts = cleanedAccounts; report.cleanup = errors.length === 0;
  if (errors.length) { report.cleanupErrors = errors; report.status = "failed"; process.exitCode = 1; }
  report.completedAt = new Date().toISOString(); report.boundaries = ["Only newly created ordinary accounts, their organization and personal repository were modified.", "The organization holds no repository so it can be removed before disabling its last temporary owner. Effective inherited repository grants are covered in the isolated live suite.", "Soft-deleted repositories and disabled account records remain subject to product retention.", "No existing account, cluster resource identity, global fault or predeployment administrator session was changed. The caller revokes its temporary administrator token."];
  await writeFile(path.join(reportDirectory, "summary.json"), JSON.stringify(report, null, 2)); console.log(`Workflow cluster acceptance ${report.status}. Report ${reportDirectory}`);
}
