/**
 * [INPUT]: 中英文项目与权限词典、组织团队样例、路径策略和授权来源。
 * [OUTPUT]: 核对项目范围、筛选、工作项跳转、创建和看板弹窗、看板错误、团队计数和权限摘要的实际渲染及原文保留。
 * [POS]: 项目交互在本地 fixture 中运行。组织团队与真实权限组件以离线数据渲染。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { NextIntlClientProvider } from "next-intl";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TeamDirectory } from "../components/access/team-directory";
import { AccessSource, PathRuleSummary } from "../components/access/repository-access";
import en from "../messages/en/directory.json";
import zh from "../messages/zh-CN/directory.json";

for (const [locale, directory] of [["en", en], ["zh-CN", zh]] as const) test.describe(`directory ${locale}`, () => {
  test.use({ locale });
  function render(child: ReactElement) {
    const props = { locale, messages: { directory }, timeZone: "UTC", children: child };
    return renderToStaticMarkup(createElement(NextIntlClientProvider, props));
  }

  test("localizes team counts, controls and empty states without translating team names", () => {
    const props = { org: "studio", canManage: true, parents: [], defaultRole: 2 };
    const member = { org: "studio", team: "Release-1", login: "alice", role: "member" };
    const content = render(createElement(TeamDirectory, { ...props, members: [member] }));
    for (const text of [directory.teams, directory.team_name, directory.login, directory.team_inheritance_help,
      directory.team_save_member, directory.team_inheritance_add, directory.team_parent, directory.team_child,
      directory.manage_default_role, directory.role_triage, "Release-1"]) expect(content).toContain(text);
    expect(content).toContain(locale === "en" ? "1 member" : "1 位成员");
    expect(content).toContain(locale === "en" ? "1 team" : "1 个团队");
    const readOnly = render(createElement(TeamDirectory, { ...props, members: [], canManage: false }));
    expect(readOnly).toContain(directory.team_none);
    expect(readOnly).not.toContain(directory.team_none_create);
  });

  test("maps access sources and path policy codes to localized summaries", () => {
    for (const [source, label] of Object.entries({
      public: directory.source_public, owner: directory.source_repository_owner, site: directory.source_site,
      direct: directory.source_direct_grant, "org/default": directory.source_org_default,
      "team/Release-1": directory.team_source.replace("{team}", "Release-1"), future: directory.source_unknown,
    })) expect(render(createElement(AccessSource, { source }))).toEqual(label);
    for (const [action, effect, labels] of [
      ["write", "deny", [directory.path_deny, directory.path_write]],
      ["read", "allow", [directory.path_allow, directory.path_read]],
    ] as const) {
      const rule = { action, effect, pattern: "src/**", subject: "alice" };
      expect(render(createElement(PathRuleSummary, { rule }))).toEqual([...labels, rule.pattern, rule.subject].join(" · "));
    }
  });

  test("keeps project scopes distinct, filters cards and opens their original work items", async ({ page }) => {
    test.skip(!!process.env.OPENGIT_TEST_URL, "Local fixtures only");
    const link = page.getByRole("link", { name: directory.projects_heading, exact: true });
    await page.goto("/alice");
    await link.click();
    await expect(page).toHaveURL("/projects?owner=alice");
    await expect(page.getByText("Workbench", { exact: true })).toBeVisible();
    await expect(page.getByText("Roadmap", { exact: true })).toHaveCount(0);
    await page.goto("/bob");
    await expect(link).toHaveCount(0);
    await page.goto("/studio");
    await link.click();
    await expect(page).toHaveURL("/projects?owner=studio");
    await expect(page.getByText("Workbench", { exact: true })).toHaveCount(0);
    await page.getByRole("link", { name: directory.project_closed, exact: true }).click();
    await page.getByText("Release-1", { exact: true }).click();
    await expect(page.getByRole("button", { name: directory.project_card_new })).toHaveCount(0);
    await link.click();
    await expect(page).toHaveURL("/projects?owner=studio&closed=1");
    await page.getByRole("link", { name: directory.project_open, exact: true }).click();
    await expect(page).toHaveURL("/projects?owner=studio");
    await expect(page.getByText("Developer-tools", { exact: true })).toBeVisible();
    await page.getByRole("searchbox", { name: directory.project_filter }).fill("road");
    await expect(page.getByText("Developer-tools", { exact: true })).toHaveCount(0);
    await page.getByText("Roadmap", { exact: true }).click();
    await page.getByRole("searchbox", { name: directory.project_find_card }).fill("realtime");
    await expect(page.getByRole("article")).toHaveCount(1);
    await page.getByRole("article").getByRole("link").click();
    await expect(page).toHaveURL("/alice/demo/issues/42");
    await page.goBack();
    await page.getByRole("searchbox", { name: directory.project_find_card }).fill("");
    await page.getByText("Fix event replay", { exact: true }).click();
    await expect(page).toHaveURL("/alice/demo/pulls/43");
    await expect(page.locator("h1")).toContainText("Fix event replay");
  });

  test("localizes project creation and board errors while preserving drafts", async ({ page }) => {
    test.skip(!!process.env.OPENGIT_TEST_URL, "Local fixtures only");
    await page.route("**/api/auth/csrf", route => route.fulfill({ json: { data: { token: "fixture" } } }));
    await page.route("**/api/projects**", route => route.fulfill({ status: 400, json: { error: { code: "BAD_REQUEST" } } }));
    await page.goto("/projects");
    await page.getByRole("button", { name: directory.project_new, exact: true }).click();
    const create = page.getByRole("form", { name: directory.project_create });
    await create.getByLabel(directory.project_owner).fill("studio");
    await create.getByLabel(directory.project_name).fill("test..project");
    await create.getByRole("button", { name: directory.project_create }).click();
    await expect(create.getByRole("alert")).toHaveText(directory.project_name_help);
    await create.getByLabel(directory.project_name).fill("test-project");
    await create.getByRole("button", { name: directory.project_create }).click();
    await expect(create.getByRole("alert")).toHaveText(directory.project_create_failed);
    await expect(create.getByLabel(directory.project_name)).toHaveValue("test-project");

    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: /Roadmap/ }).click();
    await page.getByRole("button", { name: directory.project_column_new, exact: true }).click();
    const column = page.getByRole("form", { name: directory.project_column_new });
    await column.getByLabel(directory.project_column_name).fill("Review-1");
    await column.getByRole("button", { name: directory.project_add, exact: true }).click();
    await expect(page.getByText(directory.project_column_failed, { exact: true })).toBeVisible();
    await expect(column.getByLabel(directory.project_column_name)).toHaveValue("Review-1");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: directory.project_card_new, exact: true }).click();
    const card = page.getByRole("form", { name: directory.project_card_new });
    await card.getByLabel(directory.project_repository).fill("alice/demo");
    await card.getByLabel(directory.project_number).fill("42");
    await card.getByRole("button", { name: directory.project_add, exact: true }).click();
    await expect(page.getByText(directory.project_card_failed, { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("heading", { name: "Roadmap" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  });
});
