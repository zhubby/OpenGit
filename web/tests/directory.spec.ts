/**
 * [INPUT]: 组织短路由与管理标签、仓库设置的访问权限标签和管理员目录页面的本地样例。
 * [OUTPUT]: 组织概览布局与经设置进入成员目录的导航、筛选、权限继承、角色门禁和审计分页回归。
 * [POS]: 静态原型验收，不覆盖真实服务端授权、审计 API 或写入。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { expect, test } from "@playwright/test";

test("organization overview opens members only through settings and supports filters", async ({ page }) => {
  await page.goto("/organizations");
  const directory = page.getByRole("region", { name: "Organization directory" });
  await expect(directory.getByRole("link")).toHaveCount(2);
  await directory.getByRole("link", { name: /infra/ }).click();
  await expect(page).toHaveURL("/infra");
  const details = page.getByRole("region", { name: "Organization details" });
  await expect(details.getByRole("heading", { level: 1, name: "infra" })).toBeVisible();
  await expect(details).toContainText("Operations, policy, and the long way around.");
  await expect(page.locator('a[href="/infra?tab=members"]')).toHaveCount(0);
  await expect(page.locator('a[href="/infra?tab=settings"]')).toHaveCount(1);
  const settings = details.getByRole("link", { name: "Settings", exact: true });
  await expect(settings).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  await expect(page.getByRole("region", { name: "Organization repositories" })).toContainText("infra/opengit-docs");
  const overviewMembers = page.getByRole("region", { name: "Organization members" });
  await expect(overviewMembers).toContainText("Alice Chen");
  await expect(overviewMembers).toContainText("Bob Reyes");
  await settings.click();
  await expect(page).toHaveURL("/infra?tab=settings");
  const navigation = page.getByRole("navigation", { name: "Organization settings navigation" });
  await navigation.getByRole("link", { name: "Members", exact: true }).click();
  await expect(page).toHaveURL("/infra?tab=members");

  const members = page.getByRole("region", { name: "Organization members" });
  await expect(members).toContainText("Alice Chen");
  await expect(members).toContainText("4/4");
  const filter = page.getByLabel("Filter members");
  await filter.fill("bob");
  await expect(members).toContainText("Bob Reyes");
  await expect(members).not.toContainText("Mika Ito");
  await expect(members).toContainText("1/4");
  await filter.fill("no-such-member");
  await expect(members.getByRole("status")).toContainText("No members match this filter.");

  await filter.fill("");
  await page.getByLabel("Filter by team").selectOption("on-call");
  await expect(members).toContainText("Bob Reyes");
  await expect(members).toContainText("Mika Ito");
  await expect(members).not.toContainText("Alice Chen");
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
