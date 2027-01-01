/**
 * [INPUT]: 隔离 TLS OpenGit、四种真实身份及显式写入许可。
 * [OUTPUT]: 建仓、授权与组织资料响应丢失、设置并发版本核对、归档与取消归档、个人公开仓库与置顶偏好隔离、个人与组织共享的所有者短路由、组织图标生成、建仓所有者切换与表单对齐、组织成员检索与角色下拉切换、团队和仓库安全双语表单、独立通知页、同名系统路径与仓库一级导航顺序、独立 Git 标签页读写、仓库设置中访问权限的角色边界、外部协作者隔离、邮件通知、团队继承、撤权及引用规则的真实 BFF 与浏览器验收。
 * [POS]: 只创建本套件独有组织和仓库，既有身份与仓库授权保持不变。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { readFileSync } from "node:fs";
import { expect, test, type APIRequestContext, type Browser, type BrowserContext } from "@playwright/test";
type Actor = "owner" | "reader" | "writer" | "outsider";
const tokenNames = { owner: "OPENGIT_TEST_TOKEN", reader: "OPENGIT_TEST_READER_TOKEN", writer: "OPENGIT_TEST_WRITER_TOKEN", outsider: "OPENGIT_TEST_OUTSIDER_TOKEN" };
const tokens = Object.fromEntries(Object.entries(tokenNames).map(([actor, name]) => { const file = process.env[`${name}_FILE`]; return [actor, file ? readFileSync(file, "utf8").trim() : process.env[name]]; })) as Record<Actor, string | undefined>;
const baseURL = process.env.OPENGIT_TEST_URL;
const configured = Boolean(baseURL && process.env.OPENGIT_GRPC_TARGET && Object.values(tokens).every(Boolean) && process.env.OPENGIT_TEST_ALLOW_WRITES === "1");
if (process.env.OPENGIT_TEST_REQUIRE_EXTENDED === "1" && !configured) throw new Error("Access acceptance requires the four disposable identities and explicit write authorization.");
const unique = () => `web-access-${crypto.randomUUID().replaceAll("-", "").slice(0, 18)}`;
async function csrf(request: APIRequestContext) {
  const response = await request.get("/api/auth/csrf"); expect(response.status()).toBe(200);
  return { "x-csrf-token": (await response.json()).data.token as string, origin: new URL(response.url()).origin };
}
async function mutate(request: APIRequestContext, path: string, input: unknown, method: "POST" | "PATCH" | "PUT" = "PATCH") { return request.fetch(path, { method, headers: await csrf(request), data: input }); }
async function actor(browser: Browser, who: Actor, { hasTouch = false } = {}): Promise<BrowserContext> {
  const context = await browser.newContext({ baseURL, locale: "en", hasTouch, ignoreHTTPSErrors: process.env.OPENGIT_TEST_HTTPS === "true" });
  const response = await mutate(context.request, "/api/auth/session", { token: tokens[who] }, "POST"); expect(response.status()).toBe(200); return context;
}
async function org(request: APIRequestContext) {
  const name = unique(); const response = await mutate(request, "/api/orgs", { name, description: "Disposable access acceptance" }, "POST"); expect(response.status()).toBe(201); return name;
}
async function repository(request: APIRequestContext, owner: string, name = "repository") {
  const response = await mutate(request, "/api/repos", { owner, name, description: "Disposable role boundary", branch: "main", public: false, readme: true }, "POST"); expect(response.status()).toBe(201); return `${owner}/${name}`;
}
async function member(request: APIRequestContext, organization: string, login: string, role = "member") { const response = await mutate(request, `/api/orgs/${organization}/members`, { login, role }); expect(response.status()).toBe(204); }
async function access(request: APIRequestContext, repo: string, expectedRole: string) { const response = await request.get(`/api/repos/${repo}/access`); expect(response.status()).toBe(200); const value = (await response.json()).data; expect(value.role).toBe(expectedRole); return value; }
const basicRule = { pattern: "refs/heads/main", requireMr: true, approvals: "0", checks: [], resolveThreads: false, denyForce: true, denyDelete: true, pushAllow: [], mergeAllow: [], upToDate: false, signed: false, codeowners: false, mergeChecks: [] };

test.describe("real OpenGit organization and access management", () => {
  test.use({ ignoreHTTPSErrors: process.env.OPENGIT_TEST_HTTPS === "true" });
  test.skip(!configured, "Requires the disposable real upstream and four identities.");
  test.beforeEach(() => test.skip(test.info().project.name !== "desktop", "Permission mutations run once in the desktop project."));

  test("checks a committed repository after response loss, then compares stale settings before saving", async ({ browser }) => {
    const owner = await actor(browser, "owner");
    try {
      const name = unique(), page = await owner.newPage();
      const path = `/api/repos/alice/${name}`;
      await page.goto("/new");
      let writes = 0;
      await page.route("**/api/repos", async route => {
        if (route.request().method() !== "POST") return route.continue();
        writes++;
        expect(route.request().headers()["idempotency-key"]).toBeTruthy();
        expect((await route.fetch()).status()).toBe(201);
        await route.abort("failed");
      });
      await page.getByRole("textbox", { name: "Repository name" }).fill(name);
      await page.getByRole("button", { name: "Create repository", exact: true }).click();
      await expect(page.getByRole("link", { name: `Check alice/${name}` })).toBeVisible();
      expect(writes).toBe(1);
      const read = async () => (await (await owner.request.get(path)).json()).data.repository;
      const created = await read();
      expect(created).toMatchObject({ owner: "alice", name });
      await page.goto(`/alice/${name}/settings`);
      const input = page.getByRole("textbox", { name: "Description", exact: true });
      await input.fill("Preserved draft");
      expect((await mutate(owner.request, path, { version: created.version, description: "Remote update" })).status()).toBe(200);
      const save = page.getByRole("button", { name: "Save settings", exact: true });
      await save.click();
      await expect(page.getByText("Remote update", { exact: true })).toBeVisible();
      await expect(input).toHaveValue("Preserved draft");
      await expect(save).toBeDisabled();
      expect((await read()).description).toBe("Remote update");
      await page.getByRole("button", { name: "Keep my draft" }).press("Enter");
      await save.press("Enter");
      await expect.poll(async () => (await read()).description).toBe("Preserved draft");
      const saved = await read();
      expect((await mutate(owner.request, path, { version: saved.version, archived: true, description: "Unexpected change" })).status()).toBe(400);
      await input.fill("Do not save on archive");
      page.on("dialog", dialog => dialog.accept());
      await page.getByRole("button", { name: "Archive repository", exact: true }).press("Enter");
      await expect(input).toBeDisabled();
      const resume = page.getByRole("button", { name: "Unarchive repository", exact: true });
      await expect(resume).toBeEnabled();
      const archived = await read();
      expect(archived).toMatchObject({ archived: true, description: "Preserved draft" });
      await resume.press("Enter");
      await expect(input).toBeEnabled();
      await expect(input).toHaveValue("Do not save on archive");
      expect(await read()).toMatchObject({ archived: false, description: "Preserved draft" });
    } finally { await owner.close(); }
  });

  test("reads the current direct grant without repeating a committed revocation", async ({ browser }) => {
    const owner = await actor(browser, "owner");
    try {
      const repo = await repository(owner.request, "alice", unique());
      const path = `/api/repos/${repo}/access/collaborators`;
      expect((await mutate(owner.request, path, { login: "reader", role: "2" })).status()).toBe(204);
      const page = await owner.newPage();
      await page.goto(`/${repo}/settings?tab=access`);
      let count = 0;
      await page.route(`**${path}`, async route => {
        count++;
        expect((await route.fetch()).status()).toBe(204);
        await route.abort("failed");
      });
      const form = page.getByRole("form", { name: "Manage collaborators" });
      await form.getByLabel("Username").fill("reader");
      await form.getByRole("combobox", { name: "Role", exact: true }).selectOption("0");
      await form.getByRole("checkbox").check();
      await form.getByRole("button", { name: "Save changes" }).click();
      await expect(form).toContainText("Current direct role for reader · none");
      await expect(form.getByRole("button", { name: "Save changes" })).toBeDisabled();
      expect((await access(owner.request, repo, "5")).grants.find((g: { login: string }) => g.login === "reader")).toBeUndefined();
      expect(count).toBe(1);
    } finally { await owner.close(); }
  });

  test("creates an organization, opens members only through settings and persists its real member list", async ({ browser }) => {
    const owner = await actor(browser, "owner", { hasTouch: true });
    try {
      const name = unique();
      const page = await owner.newPage();
      await page.goto("/organizations/new");
      const create = page.getByRole("form", { name: "Create organization" });
      await create.getByLabel("Organization name").fill(name);
      await create.getByRole("button", { name: "Create organization" }).click();
      await expect(page).toHaveURL(`/${name}`);
      await expect(page.locator(`a[href="/${name}?tab=members"]`)).toHaveCount(0);
      const details = page.getByRole("region", { name: "Organization details" });
      await expect(details.getByText("No organization description.")).toHaveCount(0);
      await details.getByRole("link", { name: "Settings", exact: true }).click();
      await expect(page).toHaveURL(`/${name}?tab=settings`);
      const navigation = page.getByRole("navigation", { name: "Organization settings navigation" });
      const membersLink = navigation.getByRole("link", { name: "Members", exact: true });
      await membersLink.click();
      await expect(page).toHaveURL(`/${name}?tab=members`);
      await expect(membersLink).toHaveAttribute("aria-current", "page");
      await expect(details).toHaveCount(0);
      await expect(page.getByRole("checkbox", { name: /Email notifications for organization activity/ })).toHaveCount(0);
      await expect(page.getByRole("region", { name: "Organization members" })).toContainText("alice");
      const receipt = page.locator('[data-notify="success"]');
      await expect(receipt).toHaveCount(0);
      const directory = page.getByRole("region", { name: "Organization members" });
      await expect(directory.locator("select, form")).toHaveCount(0);
      await expect(page.getByText(/Manage team|Teams and inheritance/i)).toHaveCount(0);
      const candidates = `/api/orgs/${name}/members/candidates`;
      for (const query of ["", "?q=", "?q=re&q=al", "?q=re&other=1"]) {
        expect((await owner.request.get(candidates + query)).status()).toBe(400);
      }
      const matches = await owner.request.get(candidates + "?q=REA");
      expect(matches.status()).toBe(200);
      expect((await matches.json()).data).toEqual({ logins: ["reader"] });
      expect((await (await owner.request.get(candidates + "?q=alice")).json()).data.logins).toEqual([]);

      await directory.getByRole("button", { name: "Add member" }).click();
      const add = page.getByRole("dialog", { name: "Add member" });
      const username = add.getByRole("combobox", { name: "Username" });
      const role = add.getByRole("combobox", { name: "Role", exact: true });
      const save = add.getByRole("button", { name: "Save changes" });
      await expect(username).toBeFocused();
      await expect(add.locator("select")).toHaveCount(0);
      await expect(save).toBeDisabled();
      await username.fill("alice");
      await expect(add.getByRole("status")).toHaveText("No matching users.");
      await role.click();
      await expect(add.getByRole("option")).toHaveText(["member", "owner"]);
      await expect(add.getByRole("status")).toHaveCount(0);
      await role.press("Escape");
      await expect(save).toBeDisabled();
      await page.route("**/members/candidates?*", route => route.fulfill({ status: 503 }), { times: 1 });
      await username.fill("@REA");
      await expect(add.getByRole("alert")).toBeVisible();
      await add.getByRole("button", { name: "Try again" }).click();
      const reader = add.getByRole("option", { name: "@reader" });
      await expect(reader).toBeVisible();
      await role.tap();
      await expect(add.getByRole("option")).toHaveText(["member", "owner"]);
      await role.press("Escape");
      await username.focus();
      await expect(reader).toBeVisible();
      await username.press("Tab");
      await expect(role).toBeFocused();
      await expect(reader).toHaveCount(0);
      await username.focus();
      await expect(reader).toBeVisible();
      await expect(save).toBeDisabled();
      await username.press("ArrowDown");
      await username.press("Enter");
      await expect(username).toHaveValue("reader");
      await expect(save).toBeEnabled();
      await username.fill("rea");
      await expect(save).toBeDisabled();
      await reader.click();
      await role.click();
      await expect(add.getByRole("option")).toHaveText(["member", "owner"]);
      await role.press("Escape");
      await expect(add).toBeVisible();
      await save.click();
      await expect(add).toHaveCount(0);
      await expect(receipt).toHaveText("Changes saved.");
      await page.reload();
      const row = directory.locator(".org-member-row").filter({ hasText: "@reader" });
      await expect(row).toContainText("member");
      await expect(membersLink).toHaveAttribute("aria-current", "page");
      expect((await (await owner.request.get(candidates + "?q=reader")).json()).data.logins).toEqual([]);

      const edit = page.getByRole("dialog", { name: "Edit member" });
      for (const nextRole of ["owner", "Remove member"]) {
        await row.getByRole("button", { name: "Edit @reader" }).click();
        await expect(edit).toContainText("@reader");
        await edit.getByRole("combobox", { name: "Role" }).click();
        await edit.getByRole("option", { name: nextRole, exact: true }).click();
        if (nextRole === "Remove member") {
          await edit.getByRole("button", { name: "Save changes" }).click();
          await expect(edit.getByRole("checkbox")).toBeVisible();
          await edit.getByRole("checkbox").check();
        }
        await edit.getByRole("button", { name: "Save changes" }).click();
        await expect(edit).toHaveCount(0);
        if (nextRole === "owner") await expect(row).toContainText("owner");
      }
      await expect(row).toHaveCount(0);
      const response = await owner.request.get(`/api/orgs/${name}`);
      expect((await response.json()).data.members).toEqual([expect.objectContaining({ login: "alice", role: "owner", team: "" })]);
    } finally { await owner.close(); }
  });

  test("distinguishes reserved names from system pages on a disposable instance", async ({ browser }) => {
    // 固定名称只能在每次重建的隔离实例中使用。
    test.skip(!process.env.OPENGIT_TEST_CONTROL_URL, "Fixed names require a fresh disposable instance.");
    const owner = await actor(browser, "owner");
    try {
      const page = await owner.newPage();
      for (const [name, repo, profile, path] of [
        ["new", "import", "/~new", "/~new/import"],
        ["repos", "demo", "/~repos", "/~repos/demo"],
        ["admin", "health", "/admin", "/~admin/health"],
      ]) {
        const created = await mutate(owner.request, "/api/orgs", { name, description: "System path collision" }, "POST");
        expect(created.status(), name).toBe(201);
        await repository(owner.request, name, repo);
        expect((await page.goto(profile))?.status(), profile).toBe(200);
        await page.getByRole("region", { name: "Organization repositories" }).locator(`a[href="${path}"]`).first().click();
        await expect(page).toHaveURL(path);
        await expect(page.getByRole("heading", { level: 1 })).toHaveText(`${name}/${repo}`);
        await expect(page.getByRole("heading", { level: 1 }).getByRole("link", { name, exact: true })).toHaveAttribute("href", profile);
        expect((await owner.request.get(path + "/issues", { maxRedirects: 0 })).status()).toBe(200);
        expect((await owner.request.get(`/${name}/${repo}/issues`, { maxRedirects: 0 })).status()).toBe(404);
      }
      expect((await owner.request.get("/repos/demo", { maxRedirects: 0 })).status()).toBe(404);
      expect((await owner.request.get("/new/import", { maxRedirects: 0 })).status()).toBe(200);
      expect((await owner.request.get("/admin/health", { maxRedirects: 0 })).status()).toBe(200);
    } finally { await owner.close(); }
  });

  test("lists only the profile owner's public repositories regardless of pins or viewer access and rejects organization tabs", async ({ browser }) => {
    const alice = await actor(browser, "owner");
    const reader = await actor(browser, "reader");
    const created: { request: APIRequestContext; path: string; version: string }[] = [];
    const pins = "/api/account/pinned-repositories";
    let restorePins: { repositories: string[]; version: string } | undefined;
    try {
      const prefix = unique();
      const organization = await org(alice.request);
      // 超过旧置顶上限，并让组织和读者各拥有一个同名公开仓库。
      const names = Array.from({ length: 7 }, (_, index) => `${prefix}-${index}`);
      for (const owner of ["alice", organization, "reader"]) {
        const request = owner === "reader" ? reader.request : alice.request;
        for (const name of owner === "alice" ? names : [names[0]]) {
          const response = await mutate(request, "/api/repos", { owner, name, branch: "main", description: "Public profile fixture", public: true, readme: true }, "POST");
          expect(response.status()).toBe(201);
          const { version } = (await response.json()).data.repository;
          created.push({ request, path: `/api/repos/${owner}/${name}`, version });
        }
      }
      const privateRepo = process.env.OPENGIT_TEST_REPO!;
      const previous = (await (await alice.request.get(pins)).json()).data;
      const updated = await mutate(alice.request, pins, {
        repositories: [privateRepo, `${organization}/${names[0]}`, `alice/${names[1]}`], version: previous.version,
      }, "PUT");
      expect(updated.status()).toBe(200);
      restorePins = { repositories: previous.repositories, version: (await updated.json()).data.version };
      const page = await reader.newPage();
      expect((await page.goto(`/${privateRepo}`))?.status()).toBe(200);
      const owner = page.getByRole("heading", { level: 1 }).getByRole("link", { name: "alice", exact: true });
      await expect(owner).toHaveAttribute("href", "/alice");
      await owner.click();
      await expect(page).toHaveURL("/alice");
      const self = await alice.newPage();
      await self.setViewportSize({ width: 320, height: 700 });
      await self.goto("/alice");
      for (const profile of [page, self]) {
        const list = profile.getByRole("region", { name: "Public repositories", exact: true });
        await expect(list.getByRole("heading", { name: "Public repositories", exact: true })).toBeVisible();
        await expect(profile.getByRole("heading", { name: "Pinned repositories" })).toHaveCount(0);
        await expect(list).not.toContainText("NaN");
        await expect(profile.locator(`main a[href="/${privateRepo}"]`)).toHaveCount(0);
        await expect(list.locator(`a[href="/${organization}/${names[0]}"], a[href="/reader/${names[0]}"]`)).toHaveCount(0);
        for (const name of names) await expect(list.locator(`a[href="/alice/${name}"]`)).toBeVisible();
        expect(await profile.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      }
      await page.getByRole("region", { name: "Public repositories" }).locator(`a[href="/alice/${names[6]}"]`).click();
      await expect(page).toHaveURL(`/alice/${names[6]}`);
      for (const path of ["/alice?tab=members", "/alice?tab=settings", "/alice?tab=notifications", "/users/alice", "/orgs/alice"]) {
        expect((await reader.request.get(path, { maxRedirects: 0 })).status(), path).toBe(404);
      }
    } finally {
      // 后续权限套件要求未授权用户没有可见仓库。
      try {
        if (restorePins) expect.soft((await mutate(alice.request, pins, restorePins, "PUT")).status()).toBe(200);
        for (const { request, path, version } of created) {
          expect.soft((await mutate(request, path, { version, public: false })).status()).toBe(200);
        }
      } finally { await alice.close(); await reader.close(); }
    }
  });

  test("enforces organization membership for shared repository links and protects the last owner", async ({ browser }) => {
    const owner = await actor(browser, "owner"); const outsider = await actor(browser, "outsider");
    try {
      const name = await org(owner.request);
      expect((await outsider.request.get(`/api/orgs/${name}`)).status()).toBe(404);
      expect((await outsider.request.get(`/api/orgs/${name}/members/candidates?q=rea`)).status()).toBe(404);
      expect((await mutate(outsider.request, `/api/orgs/${name}/members`, { login: "outsider", role: "owner" })).status()).toBe(403);
      expect((await mutate(owner.request, `/api/orgs/${name}/members`, { login: "alice", role: "member" })).status()).toBe(412);
      const current = (await (await owner.request.get(`/api/orgs/${name}`)).json()).data; expect(current.members).toEqual([expect.objectContaining({ login: "alice", role: "owner" })]);
      const shared = await outsider.newPage();
      expect((await shared.goto(`/${name}?tab=members`))?.status()).toBe(404);
      await expect(shared.getByRole("button", { name: "Add member" })).toHaveCount(0);
      // 即使仓库与组织管理标签同名，授权也只允许访问该仓库。
      const repo = await repository(owner.request, name, "members");
      const privateRepo = await repository(owner.request, name, "settings");
      const notificationsRepo = await repository(owner.request, name, "notifications");
      expect((await mutate(owner.request, `/api/repos/${repo}/access/collaborators`, { login: "outsider", role: "1" })).status()).toBe(204);
      try {
        const page = await owner.newPage();
        await page.goto(`/${repo}`);
        await page.getByRole("heading", { level: 1 }).getByRole("link", { name, exact: true }).click();
        await expect(page).toHaveURL(`/${name}`);
        const repositories = page.getByRole("region", { name: "Organization repositories" });
        await expect(repositories).toContainText(repo);
        await expect(repositories.locator(`a[href="/${notificationsRepo}"]`)).toBeVisible();
        await repositories.locator(`a[href="/${privateRepo}"]`).first().click();
        await expect(page.getByRole("heading", { level: 1 })).toHaveText(privateRepo);
        await page.goto(`/${notificationsRepo}`);
        await expect(page.getByRole("heading", { level: 1 })).toHaveText(notificationsRepo);
        await shared.goto(`/${repo}`);
        await expect(shared.getByRole("heading", { level: 1 }).getByRole("link", { name, exact: true }))
          .toHaveAttribute("href", `/${name}`);
        await shared.getByRole("heading", { level: 1 }).getByRole("link", { name, exact: true }).click();
        await expect(shared).toHaveURL(`/${name}`);
        await expect(shared.getByRole("region", { name: "Repositories" })).toContainText(repo);
        await expect(shared.getByRole("region", { name: "Repositories" })).not.toContainText(privateRepo);
        await expect(shared.getByRole("region", { name: "Organization members" })).toHaveCount(0);
        await expect(shared.locator(`a[href^="/${name}?tab="]`)).toHaveCount(0);
        for (const path of [`/${name}?tab=members`, `/${name}?tab=settings`, `/${name}?tab=notifications`, `/users/${name}`, `/orgs/${name}`]) {
          expect((await outsider.request.get(path, { maxRedirects: 0 })).status(), path).toBe(404);
        }
      } finally {
        expect((await mutate(owner.request, `/api/repos/${repo}/access/collaborators`, { login: "outsider", role: "0" })).status()).toBe(204);
      }
      expect((await outsider.request.get(`/api/repos/${repo}`)).status()).toBe(404);
      expect((await outsider.request.get(`/${name}`, { maxRedirects: 0 })).status()).toBe(404);
    } finally { await owner.close(); await outsider.close(); }
  });

  test("keeps the icon on description edits, saves new icons and restricts notification changes to owners", async ({ browser }) => {
    const owner = await actor(browser, "owner"); const reader = await actor(browser, "reader"); const outsider = await actor(browser, "outsider");
    try {
      const name = await org(owner.request); await member(owner.request, name, "reader");
      const ownerInitial = await owner.request.get(`/api/orgs/${name}/notifications`); expect(ownerInitial.status()).toBe(200); expect((await ownerInitial.json()).data).toEqual({ emailEnabled: true });
      const readerInitial = await reader.request.get(`/api/orgs/${name}/notifications`); expect(readerInitial.status()).toBe(200); expect((await readerInitial.json()).data).toEqual({ emailEnabled: true });
      expect((await outsider.request.get(`/api/orgs/${name}/notifications`)).status()).toBe(404);
      const disabled = await mutate(owner.request, `/api/orgs/${name}/notifications`, { emailEnabled: false }); expect(disabled.status()).toBe(200); expect((await disabled.json()).data).toEqual({ emailEnabled: false });
      expect((await (await owner.request.get(`/api/orgs/${name}/notifications`)).json()).data.emailEnabled).toBe(false);
      expect((await mutate(reader.request, `/api/orgs/${name}/notifications`, { emailEnabled: true })).status()).toBe(403);
      expect((await mutate(outsider.request, `/api/orgs/${name}/notifications`, { emailEnabled: true })).status()).toBe(403);
      const page = await owner.newPage();
      try {
        await page.goto(`/${name}?tab=settings`);
        const details = page.getByRole("region", { name: "Organization details" });
        const notice = page.locator('[data-notify="success"]');
        const icon = 'svg[data-icon="organization"]';
        const preview = details.getByRole("img", { name: "Organization icon" }).locator(icon);
        const initial = await preview.innerHTML();
        const orgPath = `/api/orgs/${name}`;
        expect((await mutate(owner.request, orgPath, { description: "Invalid icon", avatarSeed: "bad" })).status()).toBe(400);
        await details.getByLabel("Description").fill("Description only");
        const saved = page.waitForResponse(response =>
          new URL(response.url()).pathname === orgPath && response.request().method() === "PATCH");
        await details.getByRole("button", { name: "Save changes" }).click();
        const response = await saved;
        expect(response.status()).toBe(200);
        expect(response.request().postDataJSON()).toEqual({ description: "Description only", avatarSeed: "" });
        await expect(notice).toHaveText("Organization details saved.");
        await page.reload();
        await expect(details.getByLabel("Description")).toHaveValue("Description only");
        expect(await preview.innerHTML()).toBe(initial);
        let writes = 0;
        await page.route(`**${orgPath}`, async route => {
          if (route.request().method() !== "PATCH") return route.continue();
          writes++;
          if (writes > 1) return route.continue();
          expect((await route.fetch()).status()).toBe(200);
          await route.abort("failed");
        });
        await details.getByLabel("Description").fill("Recovered organization profile");
        const submitDetails = details.getByRole("button", { name: "Save changes" });
        await submitDetails.click();
        const check = details.getByRole("button", { name: "Reload saved settings" });
        await expect(check).toBeVisible();
        await expect(submitDetails).toBeDisabled();
        await expect(details.getByRole("button", { name: "Delete organization" })).toBeDisabled();
        await check.click();
        await expect(check).toHaveCount(0);
        await expect(details.getByLabel("Description")).toHaveValue("Recovered organization profile");
        expect((await (await owner.request.get(orgPath)).json()).data.organization.description).toBe("Recovered organization profile");
        expect(writes).toBe(1);
        await details.getByRole("button", { name: "Generate random icon" }).click();
        await expect.poll(() => preview.innerHTML()).not.toBe(initial);
        const generated = await preview.innerHTML();
        expect(await page.locator("aside").locator(icon).innerHTML()).toBe(generated);
        await details.getByLabel("Description").fill("Updated organization profile");
        await details.getByRole("button", { name: "Save changes" }).click();
        await expect(notice).toHaveText("Organization details saved.");
        await expect(details.getByText("Organization details saved.")).toHaveCount(0);
        const checkbox = page.getByRole("checkbox", { name: /Email notifications for organization activity/i });
        await expect(checkbox).toHaveCount(0);
        const navigation = page.getByRole("navigation", { name: "Organization settings navigation" });
        const notifications = navigation.getByRole("link", { name: "Notifications", exact: true });
        await notifications.click();
        await expect(page).toHaveURL(`/${name}?tab=notifications`);
        await expect(notifications).toHaveAttribute("aria-current", "page");
        await expect(details).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Add member" })).toHaveCount(0);
        await expect(checkbox).not.toBeChecked(); await checkbox.check();
        await expect(notice).toHaveText("Organization notification settings saved.");
        await expect(page.locator("[data-notify]")).toHaveCount(1);
        await notice.getByRole("button", { name: "Dismiss notification" }).click();
        await expect(notice).toHaveCount(0);
        await page.reload();
        await expect(checkbox).toBeChecked();
        await expect(notifications).toHaveAttribute("aria-current", "page");
        const memberPage = await reader.newPage();
        await memberPage.goto(`/${name}?tab=notifications`);
        const readOnly = memberPage.getByRole("checkbox", { name: /Email notifications for organization activity/i });
        await expect(readOnly).toBeChecked();
        await expect(readOnly).toBeDisabled();
        await page.getByRole("link", { name: "Organization overview" }).click();
        await expect(page.getByRole("region", { name: "Organization details" })).toContainText("Updated organization profile");
        expect(await details.locator(icon).innerHTML()).toBe(generated);
        await page.goto("/new");
        const chooser = page.getByRole("combobox", { name: "Owner", exact: true });
        const expectAlignedFields = async () => {
          const ownerBox = await chooser.boundingBox();
          const nameBox = await page.getByRole("textbox", { name: "Repository name" }).boundingBox();
          expect(nameBox).toMatchObject({ y: ownerBox!.y, height: ownerBox!.height });
        };
        await page.evaluate(() => document.fonts.ready);
        await expectAlignedFields();
        const branch = await page.getByRole("textbox", { name: "Default branch" }).boundingBox();
        const branchIcon = await page.locator("form svg.lucide-git-branch").boundingBox();
        expect(branchIcon!.y + branchIcon!.height / 2).toBeCloseTo(branch!.y + branch!.height / 2, 0);
        await expect(chooser.locator(icon)).toHaveCount(0);
        await chooser.click();
        const option = page.getByRole("option", { name: name + " · organization", exact: true });
        expect(await option.locator(icon).innerHTML()).toBe(generated);
        await option.click();
        expect(await chooser.locator(icon).innerHTML()).toBe(generated);
        await expectAlignedFields();
        expect((await (await owner.request.get(`/api/orgs/${name}/notifications`)).json()).data.emailEnabled).toBe(true);
      } finally { await page.close(); }
    } finally { await owner.close(); await reader.close(); await outsider.close(); }
  });

  test("applies triage and maintain roles through default and direct grants", async ({ browser }) => {
    const owner = await actor(browser, "owner"); const reader = await actor(browser, "reader");
    try {
      const name = await org(owner.request); await member(owner.request, name, "reader"); const repo = await repository(owner.request, name);
      const ownerPage = await owner.newPage();
      await ownerPage.goto(`/${name}?tab=members`);
      const policyButton = ownerPage.getByRole("button", { name: "Default repository role" });
      await policyButton.click();
      const policy = ownerPage.getByRole("dialog", { name: "Default repository role" });
      await expect(policy.locator("select")).toHaveCount(0);
      await policy.getByRole("combobox", { name: "Role" }).click();
      await expect(policy.getByRole("option")).toHaveText(["none", "read", "triage", "write", "maintain", "admin"]);
      await policy.getByRole("option", { name: "triage" }).click();
      await policy.getByRole("button", { name: "Save changes" }).click();
      await expect(policy).toHaveCount(0);
      await expect(policyButton).toContainText("triage");
      expect((await reader.request.get(`/api/orgs/${name}/members/candidates?q=out`)).status()).toBe(403);
      expect((await access(reader.request, repo, "2")).sources).toContain("org/default");
      expect((await mutate(reader.request, `/api/orgs/${name}/policy`, { role: "5" })).status()).toBe(403);
      const memberPage = await reader.newPage(); await memberPage.goto(`/${name}?tab=members`); await expect(memberPage.getByRole("region", { name: "Organization members" })).toContainText("triage");
      await expect(memberPage.locator(".org-members-main button[aria-haspopup=dialog]")).toHaveCount(0);
      const issueResponse = await owner.request.post(`/api/repos/${repo}/issues`, { headers: { ...await csrf(owner.request), "idempotency-key": crypto.randomUUID() }, data: { title: "Triage another author's issue", body: "Temporary role boundary" } }); expect(issueResponse.status()).toBe(201);
      const issue = (await issueResponse.json()).data.item;
      const updated = await mutate(reader.request, `/api/repos/${repo}/issues/${issue.number}`, { version: issue.version, state: "closed" }); expect(updated.status()).toBe(200);
      expect((await mutate(reader.request, `/api/repos/${repo}/access/collaborators`, { login: "outsider", role: "1" })).status()).toBe(403);
      expect((await mutate(owner.request, `/api/repos/${repo}/access/collaborators`, { login: "reader", role: "4" })).status()).toBe(204);
      await access(reader.request, repo, "4"); const original = (await (await reader.request.get(`/api/repos/${repo}`)).json()).data.repository;
      expect((await mutate(reader.request, `/api/repos/${repo}`, { version: original.version, description: "Maintainer updated description" })).status()).toBe(200);
      expect((await mutate(reader.request, `/api/repos/${repo}/access/rules`, basicRule, "PUT")).status()).toBe(403);
      expect((await mutate(owner.request, `/api/orgs/${name}/members`, { login: "reader", role: "remove" })).status()).toBe(204);
      expect((await reader.request.get(`/api/repos/${repo}/access`)).status()).toBe(404);
    } finally { await owner.close(); await reader.close(); }
  });

  test("inherits team grants transitively and revokes an existing session", async ({ browser }) => {
    const owner = await actor(browser, "owner"); const reader = await actor(browser, "reader");
    try {
      const name = await org(owner.request); await member(owner.request, name, "reader"); const repo = await repository(owner.request, name);
      for (const [login, team] of [["alice", "ancestor"], ["alice", "parent"], ["reader", "child"]]) expect((await mutate(owner.request, `/api/orgs/${name}/teams`, { login, team, role: "member" })).status()).toBe(204);
      expect((await mutate(owner.request, `/api/orgs/${name}/teams`, { parent: "parent", child: "child", remove: false }, "PUT")).status()).toBe(204);
      expect((await mutate(owner.request, `/api/orgs/${name}/teams`, { parent: "ancestor", child: "parent", remove: false }, "PUT")).status()).toBe(204);
      expect((await mutate(owner.request, `/api/repos/${repo}/access/collaborators`, { team: "ancestor", role: "4" })).status()).toBe(204);
      expect((await access(reader.request, repo, "4")).sources).toContain("team/ancestor");
      expect((await mutate(owner.request, `/api/orgs/${name}/teams`, { parent: "child", child: "parent", remove: false }, "PUT")).status()).toBe(400);
      expect((await mutate(owner.request, `/api/orgs/${name}/teams`, { parent: "parent", child: "child", remove: true }, "PUT")).status()).toBe(204);
      expect((await reader.request.get(`/api/repos/${repo}/access`)).status()).toBe(404);
      const current = (await (await owner.request.get(`/api/orgs/${name}`)).json()).data; expect(current.parents).toEqual([expect.objectContaining({ parent: "ancestor", child: "parent" })]);
    } finally { await owner.close(); await reader.close(); }
  });

  test("keeps tags read-only for contributors, limits settings to Access and rechecks revocation", async ({ browser }) => {
    const owner = await actor(browser, "owner");
    const outsider = await actor(browser, "outsider");
    try {
      const repo = await repository(owner.request, await org(owner.request));
      const settings = `/${repo}/settings`;
      const accessUrl = `${settings}?tab=access`;
      const tagsUrl = `/${repo}/tags`;
      const tagsApi = `/api/repos/${repo}/tags`;
      const tag = { name: "candidate/v1", target: "main" };
      expect((await mutate(owner.request, tagsApi, tag, "POST")).status()).toBe(201);
      const grants = `/api/repos/${repo}/access/collaborators`;
      const page = await outsider.newPage();
      for (const [role, label] of [["1", "read"], ["2", "triage"], ["3", "write"]]) {
        expect((await mutate(owner.request, grants, { login: "outsider", role })).status()).toBe(204);
        await page.goto(`/${repo}`);
        const navigation = page.getByRole("navigation", { name: "Repository navigation" });
        await expect(navigation.getByRole("link", { name: "Access", exact: true })).toHaveCount(0);
        const tags = navigation.getByRole("link", { name: "Tags", exact: true });
        await tags.click();
        await expect(page).toHaveURL(tagsUrl);
        await expect(tags).toHaveAttribute("aria-current", "page");
        await expect(page.getByRole("article")).toContainText(tag.name);
        await expect(page.getByRole("button", { name: /^(Create tag|Edit|Delete)$/ })).toHaveCount(0);
        if (role === "1") expect((await mutate(outsider.request, tagsApi, { ...tag, name: "forbidden" }, "POST")).status()).toBe(403);
        const link = navigation.getByRole("link", { name: "Repository settings" });
        await expect(link).toHaveAttribute("href", accessUrl);
        await link.click();
        await expect(page).toHaveURL(accessUrl);
        await expect(link).toHaveAttribute("aria-current", "page");
        await expect(page.getByRole("tablist").getByRole("tab")).toHaveText(["Access"]);
        await expect(page.getByRole("region", { name: "Your effective access" }).getByText(label, { exact: true })).toBeVisible();
        await expect(page.getByRole("form", { name: "Manage collaborators" })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Add rule" })).toHaveCount(0);
        for (const suffix of ["", "?tab=general", "?tab=webhooks", "?tab=tags"]) {
          expect((await outsider.request.get(settings + suffix, { maxRedirects: 0 })).status(), settings + suffix).toBe(404);
        }
      }
      expect((await mutate(owner.request, grants, { login: "outsider", role: "4" })).status()).toBe(204);
      await page.goto(tagsUrl);
      await expect(page.getByRole("textbox", { name: "Tag name" })).toBeEnabled();
      await page.getByRole("button", { name: "Delete", exact: true }).click();
      await page.getByRole("button", { name: "Confirm", exact: true }).click();
      await expect(page.getByText("Tag deleted.", { exact: true })).toBeVisible();
      expect((await (await owner.request.get(tagsApi)).json()).data.tags).toEqual([]);
      expect((await mutate(owner.request, grants, { login: "outsider", role: "0" })).status()).toBe(204);
      expect((await outsider.request.get(accessUrl, { maxRedirects: 0 })).status()).toBe(404);
      expect((await outsider.request.get(tagsUrl, { maxRedirects: 0 })).status()).toBe(404);
      expect((await outsider.request.get(tagsApi)).status()).toBe(404);
    } finally { await owner.close(); await outsider.close(); }
  });

  test("manages tags from the repository navigation and collaborators and rules from Access settings", async ({ browser }) => {
    const owner = await actor(browser, "owner");
    try {
      const name = await org(owner.request);
      const repo = await repository(owner.request, name);
      const page = await owner.newPage();
      for (const path of [`/${repo}/access`, `/${repo}/settings?tab=tags`, `/repos/${repo}`, `/repos/${repo}/settings?tab=access`]) {
        expect((await owner.request.get(path, { maxRedirects: 0 })).status(), path).toBe(404);
      }
      await page.goto(`/${repo}`);
      const navigation = page.getByRole("navigation", { name: "Repository navigation" });
      await expect(navigation.getByRole("link", { name: "Access", exact: true })).toHaveCount(0);
      await expect(navigation.getByRole("link")).toHaveText([
        "Overview", "Code", /^Issues\s*\d+$/, "MRs", "Forum", "Wiki", "Releases", "Tags", "Code statistics", "Repository settings",
      ]);
      const tags = navigation.getByRole("link", { name: "Tags", exact: true });
      await expect(tags).toHaveAttribute("href", `/${repo}/tags`);
      await tags.click();
      await expect(page).toHaveURL(`/${repo}/tags`);
      await expect(tags).toHaveAttribute("aria-current", "page");
      const panel = page.getByRole("region", { name: "Repository tags" });
      await expect(panel).toContainText("No tags have been created yet.");
      await panel.getByLabel("Tag name").fill("candidate/v1");
      await panel.getByLabel("Target commit, branch or tag").fill("main");
      await panel.getByRole("button", { name: "Create tag" }).click();
      await expect(panel.getByRole("status")).toHaveText("Tag created.");
      await panel.getByRole("button", { name: "Refresh" }).click();
      await expect(panel.getByRole("status")).toHaveText("Tags refreshed.");
      await expect(panel.getByRole("article")).toContainText("candidate/v1");
      await panel.getByRole("button", { name: "Edit" }).click();
      await expect(panel.getByLabel("Tag name")).toBeDisabled();
      await expect(panel.getByLabel("Target commit, branch or tag")).toHaveValue(/^[0-9a-f]{40}$/);
      await panel.getByRole("button", { name: "Cancel" }).click();
      await navigation.getByRole("link", { name: "Repository settings" }).click();
      await expect(page).toHaveURL(`/${repo}/settings`);
      await expect(page.getByRole("tablist").getByRole("tab")).toHaveText(["General", "Access", "Security", "Webhooks"]);
      await expect(page.getByRole("tab", { name: "General" })).toHaveAttribute("aria-selected", "true");
      const accessTab = page.getByRole("tab", { name: "Access", exact: true });
      await accessTab.click();
      await expect(page).toHaveURL(`/${repo}/settings?tab=access`);
      expect((await page.reload())?.status()).toBe(200);
      await expect(accessTab).toHaveAttribute("aria-selected", "true");
      const grants = page.getByRole("form", { name: "Manage collaborators" }); await grants.getByLabel("Username").fill("reader"); await grants.getByRole("combobox", { name: "Role", exact: true }).selectOption("2"); await grants.getByRole("button", { name: "Save changes" }).click(); await expect(page.locator('[data-notify="success"]')).toHaveText("Changes saved.");
      await expect(page.getByRole("region", { name: "Repository collaborators" })).toContainText("reader");
      await page.getByRole("button", { name: "Add rule" }).click(); const rule = page.getByRole("form", { name: "Reference rule refs/heads/main" }); await rule.getByLabel("Deny force push", { exact: true }).check(); await rule.getByLabel("Deny deletion", { exact: true }).check(); await rule.getByRole("button", { name: "Save changes" }).click();
      await expect.poll(async () => (await (await owner.request.get(`/api/repos/${repo}/access`)).json()).data.rules.length).toBe(1);
      const policy = page.getByRole("form", { name: "Effective reference policy" }); await policy.getByRole("button", { name: "Query policy" }).click(); await expect(policy).toContainText("Force push denied · Yes");
      const response = await owner.request.get(`/api/repos/${repo}/access?ref=refs%2Fheads%2Fmain`); expect((await response.json()).data.policy).toMatchObject({ denyForce: true, denyDelete: true });
    } finally { await owner.close(); }
  });

  test("preserves drafts on rejected writes and renders access and tags in both languages at small widths", { tag: "@i18n" }, async ({ browser }) => {
    test.setTimeout(90_000);
    const owner = await actor(browser, "owner");
    const originalLanguage = (await (await owner.request.get("/api/account/preferences")).json()).data.language;
    try {
      const name = await org(owner.request);
      const page = await owner.newPage();
      await page.goto(`/${name}?tab=members`);
      await page.getByRole("button", { name: "Edit @alice" }).click();
      const form = page.getByRole("dialog", { name: "Edit member" });
      const role = form.getByRole("combobox", { name: "Role", exact: true });
      await role.click();
      await form.getByRole("option", { name: "member", exact: true }).click();
      await form.getByRole("button", { name: "Save changes" }).click();
      await expect(form.getByRole("alert")).toBeVisible();
      await expect(form).toContainText("@alice");
      await expect(role).toHaveText("member");
      await form.getByRole("button", { name: "Cancel" }).click();
      const repo = await repository(owner.request, name);
      for (const language of ["en", "zh-CN"]) {
        expect((await mutate(owner.request, "/api/account/preferences", { language })).status()).toBe(200);
        for (const width of [1440, 390, 320]) {
          await page.setViewportSize({ width, height: 900 });
          for (const [tab, heading] of [["members", language === "en" ? "Members" : "成员"], ["notifications", language === "en" ? "Notifications" : "通知"], ["teams", language === "en" ? "Teams" : "团队"]]) {
            await page.goto(`/${name}?tab=${tab}`);
            await expect(page.getByRole("heading", { level: 1 })).toContainText(heading);
            const navigation = page.getByRole("navigation", { name: language === "en" ? "Organization settings navigation" : "组织设置导航" });
            await expect(navigation.getByRole("link", { name: heading, exact: true })).toHaveAttribute("aria-current", "page");
            if (tab === "teams") {
              await expect(page.getByRole("textbox", { name: language === "en" ? "Team name" : "团队名称", exact: true })).toBeEnabled();
              await expect(page.getByRole("button", { name: language === "en" ? "Save member" : "保存成员", exact: true })).toBeVisible();
            }
            if (tab === "members") {
              const rows = page.locator(".org-member-row");
              await expect(rows.first()).toBeVisible();
              if (width === 320) {
                await page.setViewportSize({ width, height: 640 });
                const title = language === "en" ? "Default repository role" : "默认仓库角色";
                await page.getByRole("button", { name: title }).click();
                const modal = page.getByRole("dialog", { name: title });
                await modal.getByRole("combobox").click();
                await expect(modal.getByRole("option")).toHaveCount(6);
                expect(await modal.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1)).toBe(true);
                await page.keyboard.press("Escape");
                await expect(modal).toBeVisible();
                await page.keyboard.press("Escape");
                await expect(modal).toHaveCount(0);
              }
              expect(await rows.evaluateAll(items => items.every(row => row.scrollWidth <= row.clientWidth + 1))).toBe(true);
            }
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
          }
          await page.goto(`/${repo}/settings?tab=security`);
          await expect(page.getByRole("tab", { name: language === "en" ? "Security" : "安全", exact: true })).toHaveAttribute("aria-selected", "true");
          await expect(page.getByRole("heading", { name: language === "en" ? "Deploy keys" : "部署密钥" })).toBeVisible();
          await expect(page.getByRole("button", { name: language === "en" ? "Add deploy key" : "添加部署密钥" })).toBeVisible();
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
          await page.goto(`/${repo}/settings?tab=access`);
          const selected = page.getByRole("tab", { name: language === "en" ? "Access" : "访问权限", exact: true });
          await expect(selected).toHaveAttribute("aria-selected", "true");
          await expect(page.getByRole("region", { name: language === "en" ? "Your effective access" : "你的有效访问权限" })).toBeVisible();
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
          if (width === 320) {
            await page.getByRole("link", { name: language === "en" ? "Tags" : "标签", exact: true }).click();
            await expect(page).toHaveURL(`/${repo}/tags`);
            await expect(page.getByRole("textbox", { name: language === "en" ? "Tag name" : "标签名称" })).toBeEnabled();
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
          }
        }
      }
    } finally {
      try { expect((await mutate(owner.request, "/api/account/preferences", { language: originalLanguage })).status()).toBe(200); }
      finally { await owner.close(); }
    }
  });

  test("rejects CSRF, extra fields, duplicate queries and unsupported idempotency keys", async ({ browser, request }) => {
    expect((await request.get("/api/orgs")).status()).toBe(401); const owner = await actor(browser, "owner");
    try {
      const name = await org(owner.request); const repo = await repository(owner.request, name);
      expect((await owner.request.patch(`/api/orgs/${name}/policy`, { data: { role: "1" } })).status()).toBe(403);
      expect((await mutate(owner.request, `/api/orgs/${name}/policy`, { role: "5", org: "other" })).status()).toBe(400);
      expect((await mutate(owner.request, `/api/repos/${repo}/access/collaborators`, { login: "reader", team: "dev", role: "5" })).status()).toBe(400);
      expect((await owner.request.get(`/api/repos/${repo}/access?ref=refs/heads/main&ref=refs/heads/main`)).status()).toBe(400);
      expect((await owner.request.get(`/api/orgs/${name}?unknown=1`)).status()).toBe(400);
      expect((await owner.request.patch(`/api/orgs/${name}/policy`, { headers: { ...await csrf(owner.request), "idempotency-key": "unsupported" }, data: { role: "1" } })).status()).toBe(400);
      const response = await mutate(owner.request, `/api/repos/${repo}/access/rules`, { ...basicRule, approvals: "101" }, "PUT"); expect(response.status()).toBe(400); const body = JSON.stringify(await response.json()); for (const token of Object.values(tokens)) if (token) expect(body).not.toContain(token);
    } finally { await owner.close(); }
  });
});
