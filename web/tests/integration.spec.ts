/**
 * [INPUT]: 运行中的 Next.js BFF、OPENGIT_GRPC_TARGET 与只读测试令牌。
 * [OUTPUT]: 真实 OpenGit upstream 的健康、会话、仓库读取和可选仓库事件 smoke 验收。
 * [POS]: P0 BFF 集成验收，不启动 OpenGit 服务，不执行写操作。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { expect, test } from "@playwright/test";

const target = process.env.OPENGIT_GRPC_TARGET?.trim();
const token = process.env.OPENGIT_TEST_TOKEN?.trim();
const configuredRepository = process.env.OPENGIT_TEST_REPO?.trim() ?? "";
const integrationConfigured = Boolean(target && token);

function repositoryParts(value: string): [string, string] | null {
  const match = /^([A-Za-z0-9._-]{1,128})\/([A-Za-z0-9._-]{1,128})$/.exec(value);
  return match ? [match[1], match[2]] : null;
}

test.describe("real OpenGit BFF integration", () => {
  test.skip(
    !integrationConfigured,
    "Set OPENGIT_GRPC_TARGET and OPENGIT_TEST_TOKEN to run against a live OpenGit instance.",
  );

  test("authenticates and reads the repository page through the BFF", async ({ request }) => {
    test.skip(test.info().project.name !== "desktop", "The live upstream smoke runs once in the desktop project.");
    const health = await request.get("/api/health");
    expect(health.status(), await health.text()).toBe(200);
    const healthBody = await health.json();
    expect(healthBody.data.ready).toBe(true);

    const csrf = await request.get("/api/auth/csrf");
    expect(csrf.status(), await csrf.text()).toBe(200);
    const csrfBody = await csrf.json();
    expect(csrfBody.data.token).toMatch(/^[0-9a-f-]{68}$/);

    const login = await request.post("/api/auth/session", {
      data: { token },
      headers: { "x-csrf-token": csrfBody.data.token, origin: new URL(csrf.url()).origin },
    });
    expect(login.status(), await login.text()).toBe(200);
    const loginBody = await login.json();
    expect(loginBody.data.login).toMatch(/^[^\s]{1,256}$/);
    expect(JSON.stringify(loginBody)).not.toContain(token);

    const session = await request.get("/api/session");
    expect(session.status(), await session.text()).toBe(200);
    const sessionBody = await session.json();
    expect(sessionBody.data.login).toBe(loginBody.data.login);
    expect(JSON.stringify(sessionBody)).not.toContain(token);

    const repositories = await request.get("/api/repos?limit=1");
    expect(repositories.status(), await repositories.text()).toBe(200);
    const repositoriesBody = await repositories.json();
    expect(Array.isArray(repositoriesBody.data.repositories)).toBe(true);
    expect(JSON.stringify(repositoriesBody)).not.toContain(token);
    for (const repository of repositoriesBody.data.repositories) {
      expect(repository).not.toHaveProperty("detail");
      expect(repository).not.toHaveProperty("rules");
      expect(repository).not.toHaveProperty("checks");
    }
  });

  test("reads an explicitly selected repository and event history", async ({ request }) => {
    test.skip(test.info().project.name !== "desktop", "The live upstream smoke runs once in the desktop project.");
    const parts = repositoryParts(configuredRepository);
    test.skip(
      !parts,
      "Set OPENGIT_TEST_REPO=owner/name to exercise repository-scoped BFF routes.",
    );
    const [owner, name] = parts as [string, string];

    const csrf = await request.get("/api/auth/csrf");
    const csrfBody = await csrf.json();
    const login = await request.post("/api/auth/session", {
      data: { token },
      headers: { "x-csrf-token": csrfBody.data.token, origin: new URL(csrf.url()).origin },
    });
    expect(login.status(), await login.text()).toBe(200);

    const repository = await request.get(`/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`);
    expect(repository.status(), await repository.text()).toBe(200);
    const repositoryBody = await repository.json();
    expect(repositoryBody.data.repository.owner).toBe(owner);
    expect(repositoryBody.data.repository.name).toBe(name);

    const history = await request.get(`/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/events/history?limit=1`);
    expect(history.status(), await history.text()).toBe(200);
    const historyBody = await history.json();
    expect(Array.isArray(historyBody.data.events)).toBe(true);
    expect(JSON.stringify(historyBody)).not.toContain(token);
    for (const event of historyBody.data.events) expect(event).not.toHaveProperty("detail");
  });

  test("renders the real P0 browser path", async ({ page }) => {
    test.skip(test.info().project.name !== "desktop", "The live upstream browser smoke runs once in the desktop project.");
    const parts = repositoryParts(configuredRepository);
    test.skip(!parts, "Set OPENGIT_TEST_REPO=owner/name to exercise the real P0 browser path.");
    const [owner, name] = parts as [string, string];

    await page.goto("/login");
    await page.getByLabel("OpenGit personal token").fill(token as string);
    await page.getByRole("button", { name: /Open session/ }).click();
    await expect(page).toHaveURL(/\/$/);
    await page.goto(`/repos/${owner}/${name}`);
    await expect(page.getByRole("link", { name: new RegExp(`Open repository ${owner}/${name}`) })).toHaveCount(0);
    await expect(page.getByRole("link", { name: new RegExp(`${owner}/`) }).first()).toBeVisible();

    await page.getByRole("link", { name: "Code" }).click();
    await expect(page.getByRole("navigation", { name: "Repository ref" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Archive" })).toHaveAttribute("href", new RegExp(`/api/repos/${owner}/${name}/archive`));

    await page.goto(`/repos/${owner}/${name}/issues`);
    await expect(page.getByRole("region", { name: "Repository issues" })).toBeVisible();
    const issue = page.getByRole("region", { name: "Repository issues" }).getByRole("link").first();
    await issue.click();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByLabel("Comment on issue")).toBeVisible();
  });
});
