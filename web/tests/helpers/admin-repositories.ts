/**
 * [INPUT]: 临时 TLS 实例中的管理员页面、普通仓库所有者会话和逐次读取的 CSRF 证明。
 * [OUTPUT]: 跨所有者建仓、普通读取隔离、改名与公开、版本冲突、归档、回收站、恢复、分页回读及重新设为私有。
 * [POS]: admin-live 专用操作路径，所有写入仅作用于本次随机命名的仓库。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

export async function checkAdminRepositories(page: Page, owner: APIRequestContext,
  proof: (request: APIRequestContext) => Promise<Record<string, string>>) {
  const request = page.request;
  const key = "managed-repo-" + crypto.randomUUID().slice(0, 8);
  const root = "/api/admin/repositories";
  const filters = "?owner=reader&q=" + key;
  const dialog = page.getByRole("dialog");
  const row = (name: string) => page.getByRole("article", { name: "reader/" + name, exact: true });
  const button = (name: string) => dialog.getByRole("button", { name, exact: true });
  const edited = key + "-renamed";
  const item = row(edited);
  const path = "reader/" + edited;

  async function confirm(label: string, status = 200) {
    const saved = page.waitForResponse(response => new URL(response.url()).pathname.startsWith(root)
      && response.request().method() !== "GET");
    await button(label).click();
    const response = await saved;
    expect(response.status(), label).toBe(status);
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Repository management" })).toHaveAttribute("aria-busy", "false");
    if (status !== 204) return (await response.json()).data.repository;
  }

  for (const query of ["state=all", "state=deleted&state=active", "after=-1", "limit=0", "owner=a/b", "extra=1"]) {
    expect((await request.get(root + "?" + query)).status()).toBe(400);
  }
  await page.goto("/admin/repositories" + filters);
  const create = page.getByRole("button", { name: "New repository", exact: true });
  const name = dialog.getByLabel("Repository name");
  await create.click();
  await expect(dialog.getByLabel("Owner (username or organization)")).toHaveValue("reader");
  await name.fill("discard");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await create.click();
  await expect(name).toHaveValue("");
  await name.fill(key);
  await dialog.getByLabel("Description").fill("Private draft");
  await dialog.getByLabel("Initialize with README").check();
  await button("Review").click();
  await expect(dialog).toContainText("reader/" + key);
  await expect(dialog).toContainText("Initialize with README");
  await expect(dialog).toContainText("Private");
  const original = await confirm("Confirm creation", 201);
  expect(original).toMatchObject({ owner: "reader", name: key, branch: "main", public: false, canRead: false });
  await expect(row(key)).toContainText("Private draft");
  await expect(row(key).getByRole("link")).toHaveCount(0);
  const ordinary = "/api/repos/reader/" + key;
  expect((await request.get(ordinary)).status()).toBe(404);
  expect((await owner.get(ordinary)).status()).toBe(200);
  const readme = ordinary + "/code?action=file&revision=main&path=README.md";
  expect((await request.get(readme)).status()).toBe(404);
  expect((await owner.get(readme)).status()).toBe(200);
  const url = root + "/" + original.id;
  const headers = await proof(request);
  for (const method of ["PATCH", "DELETE"]) {
    expect((await owner.fetch(url, { method, headers: await proof(owner), data: {} })).status()).toBe(403);
  }
  const stale = { version: original.version, archived: true };
  expect((await request.patch(url, { headers: { origin: headers.origin }, data: stale })).status()).toBe(403);
  expect((await request.patch(url, { headers, data: { ...stale, public: true } })).status()).toBe(400);

  await page.setViewportSize({ width: 320, height: 640 });
  await row(key).getByRole("button", { name: "Edit", exact: true }).click();
  await expect(button("Review")).toBeDisabled();
  await name.fill(edited);
  await dialog.getByLabel("Description").fill("Updated description");
  await dialog.getByLabel("Visible to everyone").check();
  await button("Review").click();
  await expect(dialog).toContainText("Anyone will be able to read");
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  const changed = await confirm("Confirm changes");
  expect(changed).toMatchObject({ id: original.id, name: edited, public: true, canRead: true });
  await expect(item).toContainText("Updated description");
  await expect(item.getByRole("link")).toHaveAttribute("href", "/" + path);
  expect((await request.patch(url, { headers: await proof(request), data: stale })).status()).toBe(409);
  expect((await request.get("/api/repos/" + path)).status()).toBe(200);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await item.getByRole("button", { name: "Archive", exact: true }).click();
  await confirm("Confirm archive");
  await expect(item).toContainText("Archived");
  await expect(item.getByRole("button", { name: "Edit" })).toHaveCount(0);
  await item.getByRole("button", { name: "Unarchive" }).click();
  const reopened = await confirm("Confirm unarchive");
  await expect(item).toContainText("Active");
  const wrong = { version: reopened.version, confirmName: "reader/wrong" };
  expect((await request.delete(url, { headers: await proof(request), data: wrong })).status()).toBe(400);
  await item.getByRole("button", { name: "Delete" }).click();
  await dialog.getByRole("textbox").fill(edited);
  await expect(button("Move to trash")).toBeDisabled();
  await dialog.getByRole("textbox").fill(path);
  await confirm("Move to trash", 204);
  await expect(item).toHaveCount(0);
  expect((await owner.get("/api/repos/" + path)).status()).toBe(404);

  await page.getByRole("combobox", { name: "Repository status" }).click();
  await page.getByRole("option", { name: "Trash" }).click();
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(item).toContainText("Trash");
  await expect(item.getByRole("link")).toHaveCount(0);
  await item.getByRole("button", { name: "Restore" }).click();
  await confirm("Confirm restore");
  await expect(item).toHaveCount(0);
  expect((await owner.get("/api/repos/" + path)).status()).toBe(200);

  const other = key + "-second";
  const data = { owner: "reader", name: other, public: false, description: "", readme: false };
  expect((await request.post(root, { headers: await proof(request), data })).status()).toBe(201);
  await page.goto("/admin/repositories" + filters + "&limit=1&state=active");
  await expect(item).toBeVisible();
  await page.getByRole("link", { name: "Next page" }).click();
  await expect(row(other)).toBeVisible();
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toMatchObject({ q: key, owner: "reader", state: "active" });
  await page.getByRole("link", { name: "Previous page" }).click();
  await expect(item).toBeVisible();

  // 共享验收实例中的公开仓库会改变后续访客可见范围和分页总数。
  await item.getByRole("button", { name: "Edit", exact: true }).click();
  await dialog.getByLabel("Visible to everyone").uncheck();
  await button("Review").click();
  const hidden = await confirm("Confirm changes");
  expect(hidden).toMatchObject({ id: original.id, public: false, canRead: false });
  expect((await request.get("/api/repos/" + path)).status()).toBe(404);
  expect((await owner.get("/api/repos/" + path)).status()).toBe(200);
}
