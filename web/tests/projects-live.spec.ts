/**
 * [INPUT]: 一次性 TLS 实例、完整个人令牌、只读账号和双方可读取的测试议题。
 * [OUTPUT]: 验证个人和组织入口的同名项目隔离、创建、关闭筛选与续页、看板回跳、卡片移动、合并请求跳转及成员权限。
 * [POS]: 隔离实例中的项目浏览器回归，只在临时组织和新建项目内写入。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { readFileSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import directory from "../messages/en/directory.json";

const ownerFile = process.env.OPENGIT_TEST_TOKEN_FILE;
const readerFile = process.env.OPENGIT_TEST_READER_TOKEN_FILE;
const repo = process.env.OPENGIT_TEST_REPO;
const number = process.env.OPENGIT_TEST_ISSUE_NUMBER ?? "1";
const enabled = Boolean(process.env.OPENGIT_TEST_URL && ownerFile && readerFile && repo && process.env.OPENGIT_TEST_ALLOW_WRITES === "1");
if (!enabled && process.env.OPENGIT_TEST_REQUIRE_LIVE === "1") throw new Error("Projects require a disposable instance, owner, reader and test repository.");
test.skip(!enabled, "Requires the disposable OpenGit project environment.");
test.use({ ignoreHTTPSErrors: process.env.OPENGIT_TEST_HTTPS === "true", locale: "en" });

async function write(request: APIRequestContext, path: string, data: object, method: "POST" | "PATCH" = "POST") {
  const csrf = await request.get("/api/auth/csrf");
  expect(csrf.status()).toBe(200);
  const headers = { origin: new URL(csrf.url()).origin, "x-csrf-token": (await csrf.json()).data.token };
  const response = await request.fetch(path, { method, headers, data });
  expect(response.ok(), path).toBe(true);
  return response;
}

async function signIn(page: Page, file: string): Promise<string> {
  const response = await write(page.request, "/api/auth/session", { token: readFileSync(file, "utf8").trim() });
  return (await response.json()).data.login;
}

async function createOrganization(request: APIRequestContext) {
  const name = "boards-" + crypto.randomUUID().slice(0, 12);
  await write(request, "/api/orgs", { name, description: "Project acceptance" });
  return name;
}

const projectsLink = (page: Page) => page.getByRole("link", { name: directory.projects_heading, exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const projectPath = (owner: string) => "/projects?owner=" + encodeURIComponent(owner);

async function fits(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

async function enterProjects(page: Page, owner: string) {
  await page.goto("/" + owner);
  await expect(projectsLink(page)).toHaveAttribute("href", projectPath(owner));
  await fits(page);
  await projectsLink(page).click();
  await expect(page).toHaveURL(projectPath(owner));
  await fits(page);
}

async function createProject(page: Page, owner: string, name: string) {
  await button(page, directory.project_new).click();
  const field = page.getByLabel(directory.project_owner, { exact: true });
  await expect(field).toHaveValue(owner);
  await expect(field).not.toBeEditable();
  await page.getByLabel(directory.project_name, { exact: true }).fill(name);
  await page.getByLabel(directory.description).fill("Owned by " + owner);
  await fits(page);
  const created = page.waitForResponse(response =>
    new URL(response.url()).pathname === "/api/projects" && response.request().method() === "POST");
  await button(page, directory.project_create).click();
  const response = await created;
  expect(response.status()).toBe(201);
  const { project } = (await response.json()).data;
  expect(project).toMatchObject({ owner, name, description: "Owned by " + owner });
  await expect(page).toHaveURL(url => url.pathname === "/projects/" + project.id);
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  await fits(page);
  return project as { id: string; version: string };
}

async function checkLastPage(page: Page, owner: string, closed: boolean) {
  const response = page.waitForResponse(result => new URL(result.url()).pathname === "/api/projects"
    && result.request().method() === "GET");
  await button(page, directory.projects_more).click();
  const last = await response;
  const query = new URL(last.url()).searchParams;
  expect(query.get("owner")).toBe(owner);
  expect(query.get("closed") === "1").toBe(closed);
  expect((await last.json()).data).toEqual({ projects: [], next: "0" });
  await expect(button(page, directory.projects_more)).toHaveCount(0);
}

test("keeps the owner when creating, returning and filtering same-name personal and organization projects", async ({ page }) => {
  const login = await signIn(page, ownerFile!);
  const org = await createOrganization(page.request);
  const name = "roadmap-" + crypto.randomUUID().slice(0, 8);
  await enterProjects(page, login);
  const personal = await createProject(page, login, name);
  await projectsLink(page).click();
  await expect(page).toHaveURL(projectPath(login));
  await expect(page.getByText("Owned by " + login, { exact: true })).toBeVisible();

  await enterProjects(page, org);
  await expect(page.getByText(name, { exact: true })).toHaveCount(0);
  const shared = await createProject(page, org, name);
  expect(shared.id).not.toBe(personal.id);
  await projectsLink(page).click();
  await expect(page).toHaveURL(projectPath(org));
  await expect(page.getByText("Owned by " + org, { exact: true })).toBeVisible();
  await expect(page.getByText("Owned by " + login, { exact: true })).toHaveCount(0);

  await enterProjects(page, login);
  await expect(page.getByText("Owned by " + login, { exact: true })).toBeVisible();
  await checkLastPage(page, login, false);
  await expect(page.getByText("Owned by " + org, { exact: true })).toHaveCount(0);
  for (const project of [personal, shared]) {
    await write(page.request, "/api/projects/" + project.id, { version: project.version, closed: true }, "PATCH");
  }
  await enterProjects(page, org);
  await expect(page.getByText(name, { exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "Closed", exact: true }).click();
  await expect(page).toHaveURL(url => url.searchParams.get("owner") === org && url.searchParams.get("closed") === "1");
  await expect(page.getByText("Owned by " + org, { exact: true })).toBeVisible();
  await checkLastPage(page, org, true);
  await page.getByText(name, { exact: true }).click();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  await expect(button(page, directory.project_card_new)).toHaveCount(0);
  await projectsLink(page).click();
  await expect(page).toHaveURL(projectPath(org) + "&closed=1");
  await expect(page.getByText("Owned by " + login, { exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "Open", exact: true }).click();
  await expect(page).toHaveURL(projectPath(org));
  await expect(page.getByText(name, { exact: true })).toHaveCount(0);
});

test("adds and moves a real issue at 320px and limits organization members to viewing it", async ({ page, browser }) => {
  const login = await signIn(page, ownerFile!);
  const org = await createOrganization(page.request);
  const title = (await (await page.request.get(`/api/repos/${repo}/issues/${number}`)).json()).data.item.title;
  await page.setViewportSize({ width: 320, height: 680 });
  await enterProjects(page, org);
  const board = await createProject(page, org, "sprint");
  await button(page, directory.project_card_new).click();
  await page.getByLabel(directory.project_repository).fill(repo!);
  await page.getByLabel(directory.project_number).fill(number);
  await fits(page);
  await button(page, directory.project_add).click();
  const issue = page.locator(`a[href="/${repo}/issues/${number}"]`);
  await expect(issue.first()).toBeVisible();
  await expect(page.getByText(title, { exact: true })).toBeVisible();
  const move = page.getByLabel(directory.project_move.replace("{item}", `${repo}#${number}`), { exact: true });
  await expect(move).toHaveValue("1");
  const moved = page.waitForResponse(response => response.request().method() === "PATCH"
    && new URL(response.url()).pathname.startsWith(`/api/projects/${board.id}/items/`));
  await move.selectOption({ label: "In Progress" });
  expect((await moved).status()).toBe(200);
  await page.reload();
  await expect(move).toHaveValue("2");
  await expect(issue.first()).toBeVisible();
  await fits(page);

  await issue.first().click();
  await expect(page).toHaveURL(`/${repo}/issues/${number}`);
  await expect(page.locator("h1")).toContainText(title);

  const reader = await browser.newPage({ baseURL: process.env.OPENGIT_TEST_URL, locale: "en",
    ignoreHTTPSErrors: process.env.OPENGIT_TEST_HTTPS === "true" });
  try {
    const member = await signIn(reader, readerFile!);
    await write(page.request, `/api/orgs/${org}/members`, { login: member, role: "member" }, "PATCH");
    await reader.goto("/" + login);
    await expect(projectsLink(reader)).toHaveCount(0);
    await enterProjects(reader, org);
    await expect(button(reader, directory.project_new)).toHaveCount(0);
    await reader.getByText("sprint", { exact: true }).click();
    await expect(reader).toHaveURL(url => url.pathname === "/projects/" + board.id);
    await expect(reader.getByText(title, { exact: true })).toBeVisible();
    await expect(button(reader, directory.project_card_new)).toHaveCount(0);
    await expect(button(reader, directory.project_column_new)).toHaveCount(0);
    await expect(reader.getByLabel(/^Move .* to column$/)).toHaveCount(0);
  } finally { await reader.close(); }
});

test("links a merge request from a new column to its own review page", async ({ page }) => {
  await signIn(page, ownerFile!);
  const org = await createOrganization(page.request);
  const record = await write(page.request, `/api/repos/${repo}/pulls`, {
    title: "Check board links", body: "Project card", head: process.env.OPENGIT_TEST_ALTERNATE_REF ?? "feature/web-p0", base: "main",
  });
  const mr = (await record.json()).data.item;
  await enterProjects(page, org);
  await createProject(page, org, "releases");
  await button(page, directory.project_column_new).click();
  await page.getByLabel(directory.project_column_name).fill("Review");
  await button(page, directory.project_add).click();
  await button(page, directory.project_add_to.replace("{name}", "Review")).click();
  await page.getByLabel(directory.project_repository).fill(repo!);
  await page.getByLabel(directory.project_number).fill(mr.number);
  await page.getByLabel(directory.project_note).fill("Needs a reviewer");
  await button(page, directory.project_add).click();
  const column = page.getByRole("region", { name: "Review", exact: true });
  await expect(column.getByText("Needs a reviewer")).toBeVisible();
  await page.reload();
  await column.getByText(mr.title, { exact: true }).click();
  await expect(page).toHaveURL(`/${repo}/pulls/${mr.number}`);
  await expect(page.locator("h1")).toContainText(mr.title);
});
