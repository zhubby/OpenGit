/**
 * [INPUT]: 组织短路由与管理标签、仓库设置的访问权限标签和管理员目录页面的本地样例。
 * [OUTPUT]: 组织图标与成员头像区分、组织详情、通知、成员和团队页的共享设置导航、直接成员只读筛选、仓库权限继承、角色门禁、管理列表筛选、只读操作和分页回归。
 * [POS]: 静态原型验收，不覆盖真实服务端授权、审计 API 或写入。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { expect, test } from "@playwright/test";

test("organization settings share navigation across details, notifications and member filters", async ({ page }) => {
  const icon = 'svg[data-icon="organization"]';
  await page.goto("/");
  const home = page.getByRole("region", { name: "My organizations" });
  const building = await home.locator('a[href="/infra"]').locator(icon).innerHTML();
  expect(await home.locator('a[href="/studio"]').locator(icon).innerHTML()).not.toBe(building);
  await page.goto("/organizations");
  const directory = page.getByRole("region", { name: "Organization directory" });
  await expect(directory.getByRole("link")).toHaveCount(2);
  expect(await directory.getByRole("link", { name: /infra/ }).locator(icon).innerHTML()).toBe(building);
  await directory.getByRole("link", { name: /infra/ }).click();
  await expect(page).toHaveURL("/infra");
  const details = page.getByRole("region", { name: "Organization details" });
  expect(await details.locator(icon).innerHTML()).toBe(building);
  await expect(details.getByRole("heading", { level: 1, name: "infra" })).toBeVisible();
  await expect(details).toContainText("Operations, policy, and the long way around.");
  await expect(page.locator('a[href="/infra?tab=members"]')).toHaveCount(0);
  await expect(page.locator('a[href="/infra?tab=notifications"]')).toHaveCount(0);
  await expect(page.locator('a[href="/infra?tab=settings"]')).toHaveCount(1);
  const settings = details.getByRole("link", { name: "Settings", exact: true });
  await expect(settings).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  await expect(page.getByRole("region", { name: "Organization repositories" })).toContainText("infra/opengit-docs");
  const overviewMembers = page.getByRole("region", { name: "Organization members" });
  await expect(overviewMembers).toContainText("Alice Chen");
  await expect(overviewMembers).toContainText("Bob Reyes");
  await expect(overviewMembers).not.toContainText(/maintainers|on-call/i);
  await expect(overviewMembers.locator(icon)).toHaveCount(0);
  await expect(overviewMembers.locator(".org-person-row > svg").first()).toBeVisible();
  const navigation = page.getByRole("navigation", { name: "Organization settings navigation" });
  const email = page.getByRole("checkbox", { name: /Email notifications for organization activity/ });
  async function checkSection(tab: string, label: string) {
    const href = "/infra?tab=" + tab;
    await expect(page).toHaveURL(href);
    await expect(navigation.getByRole("link")).toHaveCount(4);
    await expect(navigation.locator('[aria-current="page"]')).toHaveCount(1);
    const active = navigation.getByRole("link", { name: label, exact: true });
    await expect(active).toHaveAttribute("href", href);
    await expect(active).toHaveAttribute("aria-current", "page");
    expect(await page.locator("aside").locator(icon).innerHTML()).toBe(building);
  }
  await settings.click();
  await checkSection("settings", "Organization details");
  expect(await page.getByRole("img", { name: "Organization icon" }).locator(icon).innerHTML()).toBe(building);
  await expect(email).toHaveCount(0);
  await navigation.getByRole("link", { name: "Notifications", exact: true }).click();
  await checkSection("notifications", "Notifications");
  await expect(details).toHaveCount(0);
  await expect(overviewMembers).toHaveCount(0);
  await expect(email).toBeVisible();
  await page.reload();
  await checkSection("notifications", "Notifications");
  await expect(email).toBeDisabled();
  await navigation.getByRole("link", { name: "Members", exact: true }).click();
  await checkSection("members", "Members");
  await expect(details).toHaveCount(0);
  await expect(email).toHaveCount(0);

  const members = page.getByRole("region", { name: "Organization members" });
  await expect(members).toContainText("Alice Chen");
  await expect(members).toContainText("4/4");
  expect(await members.locator(".org-member-row").evaluateAll(rows =>
    rows.every(row => row.scrollWidth <= row.clientWidth + 1))).toBe(true);
  const filter = page.getByLabel("Filter members");
  await filter.fill("bob");
  await expect(members).toContainText("Bob Reyes");
  await expect(members).not.toContainText("Mika Ito");
  await expect(members).toContainText("1/4");
  await filter.fill("no-such-member");
  await expect(members.getByRole("status")).toContainText("No members match this filter.");

  await filter.fill("@MIKA");
  await expect(members).toContainText("Mika Ito");
  await expect(members).toContainText("1/4");
  await filter.fill("Chen");
  await expect(members).toContainText("Alice Chen");
  await filter.fill("");
  await expect(members.locator(".org-member-row")).toHaveCount(4);
  await expect(members).not.toContainText(/maintainers|on-call|teams/i);
  await expect(members.locator("select, form, button[aria-haspopup=dialog]")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Organization teams" })).toHaveCount(0);
  await navigation.getByRole("link", { name: "Organization details", exact: true }).click();
  await checkSection("settings", "Organization details");
  await expect(details).toBeVisible();
  await expect(members).toHaveCount(0);
});

test("create menu and organization directory link to the organization form", async ({ page }) => {
  await page.goto("/organizations");
  await expect(page.getByRole("link", { name: "Create organization", exact: true })).toHaveAttribute("href", "/organizations/new");
  await expect(page.getByRole("form", { name: "Create organization" })).toHaveCount(0);
  await page.getByLabel("Create new").click();
  const createMenu = page.getByRole("banner");
  await expect(createMenu.getByRole("link", { name: "New organization" })).toHaveAttribute("href", "/organizations/new");
  await expect(createMenu.getByRole("link", { name: "New repository" })).toHaveAttribute("href", "/new");
  await createMenu.getByRole("link", { name: "New organization" }).click();
  await expect(page).toHaveURL("/organizations/new");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Create organization");
  await expect(page.getByRole("form", { name: "Create organization" })).toBeVisible();
  await page.goto("/explore");
  await expect(page.getByRole("button", { name: "Create repository" })).toHaveCount(0);
  await expect(page.getByText("LIVE", { exact: true })).toHaveCount(0);
});

test("repository settings opens read-only access with inherited grants and branch rules", async ({ page }) => {
  await page.goto("/alice/demo");
  const nav = page.getByRole("navigation", { name: "Repository navigation" });
  await expect(nav.getByRole("link", { name: "Access", exact: true })).toHaveCount(0);
  const settings = nav.getByRole("link", { name: "Repository settings" });
  await settings.click();
  await expect(page).toHaveURL("/alice/demo/settings?tab=access");
  await expect(settings).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("tab")).toHaveText(["Access"]);
  const collaborators = page.getByRole("region", { name: "Repository collaborators" });
  await expect(collaborators).toContainText("on-call");
  await expect(collaborators).toContainText("inherited");
  await collaborators.getByRole("button", { name: "Inherited" }).click();
  await expect(collaborators).not.toContainText("on-call");
  await expect(collaborators).toContainText("bob");

  const rules = page.getByRole("region", { name: "Branch protection rules" });
  await expect(rules).toContainText("refs/heads/main");
  await rules.getByRole("button", { name: "Shown" }).click();
  await expect(rules).toContainText("Rules hidden for this view.");
  await rules.getByRole("button", { name: "Hidden" }).click();
  await expect(rules).toContainText("refs/heads/main");
});

test("the command bar opens access in repository settings", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("textbox", { name: "Search OpenGit" }).fill("alice/demo access");
  const result = page.getByRole("link", { name: /^alice\/demo access/i });
  await expect(result).toHaveAttribute("href", "/alice/demo/settings?tab=access");
  await result.click();
  await expect(page.getByRole("tab", { name: "Access" })).toHaveAttribute("aria-selected", "true");
});

test("admin health role preview exposes a simulated forbidden member view", async ({ page }) => {
  await page.goto("/admin/health");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Health");
  await expect(page.getByText("18,420")).toBeVisible();
  await expect(page.getByText("Control plane ready")).toBeVisible();
  await page.getByRole("button", { name: "Member" }).click();
  await expect(page.getByRole("status")).toContainText("403");
  await expect(page.getByText("18,420")).toHaveCount(0);
  await expect(page.getByText("Admin access required")).toBeVisible();
  await page.getByRole("button", { name: "Admin" }).click();
  await expect(page.getByText("18,420")).toBeVisible();
});

test("admin organization management keeps search on paging and resets the cursor when searching", async ({ page }) => {
  await page.goto("/admin/organizations?limit=1&q=i");
  const navigation = page.getByRole("navigation", { name: "Admin navigation" });
  await expect(navigation.getByRole("link", { name: "Organization management" })).toHaveAttribute("aria-current", "page");
  await expect(navigation.getByRole("link", { name: "Project management" })).toHaveAttribute("href", "/admin/projects");
  await expect(navigation.getByRole("link", { name: "User management" })).toHaveAttribute("href", "/admin/users");
  const list = page.getByRole("region", { name: "Organization management" });
  const pages = page.getByRole("navigation", { name: "List pagination" });
  await expect(page.getByRole("button", { name: "New organization" })).toBeDisabled();
  await expect(list.getByRole("button", { name: "Edit" })).toBeDisabled();
  await expect(list.getByRole("article")).toHaveCount(1);
  await expect(list.getByRole("link", { name: "infra" })).toHaveAttribute("href", "/admin/organizations/infra");
  await expect(pages.getByRole("button", { name: "Previous page" })).toBeDisabled();
  await pages.getByRole("link", { name: "Next page" }).click();
  await expect(list.getByRole("link", { name: "studio" })).toBeVisible();
  await expect(pages).toContainText("Page 2");
  await expect(pages.getByRole("button", { name: "Next page" })).toBeDisabled();
  await expect(page.getByRole("searchbox")).toHaveValue("i");
  await pages.getByRole("link", { name: "Previous page" }).click();
  await expect(list.getByRole("link", { name: "infra" })).toBeVisible();
  await pages.getByRole("link", { name: "Next page" }).click();
  await expect(pages).toContainText("Page 2");
  await page.getByRole("searchbox").fill("POLICY");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(list.getByRole("link", { name: "infra" })).toBeVisible();
  await expect(pages).toContainText("Page 1");
  expect(new URL(page.url()).searchParams.has("after")).toBe(false);
  await list.getByRole("link", { name: "infra" }).click();
  await expect(page.getByRole("heading", { name: "infra", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete", exact: true })).toBeDisabled();
  await expect(page.getByRole("link", { name: "Manage organization projects" })).toHaveAttribute("href", "/admin/projects?owner=infra&closed=1");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
});

test("admin project management combines owner, keyword and closed filters with cursor paging", async ({ page }) => {
  await page.goto("/admin/projects?limit=1&q=o&closed=1");
  const list = page.getByRole("region", { name: "Project management" });
  const pages = page.getByRole("navigation", { name: "List pagination" });
  const search = page.getByRole("search", { name: "Project management" });
  await expect(page.getByRole("button", { name: "New project" })).toBeDisabled();
  await expect(list.getByRole("button", { name: "Close", exact: true })).toBeDisabled();
  await expect(list.getByRole("heading")).toHaveText("studio/roadmap");
  await pages.getByRole("link", { name: "Next page" }).click();
  await expect(list.getByRole("heading")).toHaveText("infra/operations");
  await expect(list.getByRole("button", { name: "Reopen" })).toBeDisabled();
  await expect(list.getByText("Closed", { exact: true })).toBeVisible();
  await expect(search.getByRole("checkbox")).toBeChecked();
  await expect(search.getByRole("searchbox")).toHaveValue("o");
  await pages.getByRole("link", { name: "First page" }).click();
  await expect(list.getByRole("heading")).toHaveText("studio/roadmap");
  await search.getByRole("textbox", { name: "Owner" }).fill("infra");
  await search.getByRole("button").click();
  await expect(list.getByRole("heading")).toHaveText("infra/operations");
  await expect(pages.getByRole("button", { name: "Next page" })).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  await search.getByRole("checkbox").uncheck();
  await search.getByRole("button").click();
  await expect(list).toContainText("No projects match the query.");
});

test("audit log filters categories and paginates results", async ({ page }) => {
  await page.goto("/account/audit");
  const audit = page.getByRole("region", { name: "Audit events" });
  await expect(audit).toContainText("repository.created");
  await page.getByLabel("Filter audit category").selectOption("identity");
  await expect(audit).toContainText("session.revoked");
  await expect(audit).not.toContainText("repository.created");
  await expect(audit).toContainText("Page 1 / 1");
  await page.getByLabel("Filter audit category").selectOption("all");
  await expect(audit.getByRole("button", { name: "Next audit page" })).toBeEnabled();
  await audit.getByRole("button", { name: "Next audit page" }).click();
  await expect(audit).toContainText("Page 2 /");
  await expect(audit.getByRole("button", { name: "Previous audit page" })).toBeEnabled();
});

test("unknown directory resources return 404", async ({ request }) => {
  for (const path of [
    "/ghost?tab=members",
    "/ghost?tab=notifications",
    "/ghost/missing/settings?tab=access",
    "/alice/missing/settings?tab=access",
    "/alice/demo/settings",
    "/alice/demo/settings?tab=general",
    "/admin/health?role=member",
  ]) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(path.startsWith("/admin/") ? 200 : 404);
  }
});
