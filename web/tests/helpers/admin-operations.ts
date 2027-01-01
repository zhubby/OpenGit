/**
 * [INPUT]: 已在一次性 TLS 实例登录的管理员页面、临时仓库与独立备份目录。
 * [OUTPUT]: 中文窄屏运维弹窗、取消、备份、单仓巡检和索引重建、服务令牌退出清理、轮换及撤销验收。
 * [POS]: 由 admin-live 调用，令牌仅检查展示与元数据，不记录明文或轮换凭据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, type Page } from "@playwright/test";
import type { OperationsSnapshot } from "../../lib/admin/operations";

const operations = "/api/admin/operations";
const serviceToken = "/api/admin/service-token";
const accountTokens = "/api/account/tokens";

async function proof(page: Page) {
  const response = await page.request.get("/api/auth/csrf");
  expect(response.status()).toBe(200);
  return { origin: new URL(response.url()).origin, "x-csrf-token": (await response.json()).data.token as string };
}

async function snapshot(page: Page): Promise<OperationsSnapshot> {
  const response = await page.request.get(operations);
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toContain("no-store");
  return (await response.json()).data;
}

export async function checkOperations(page: Page, repository: string) {
  if (!process.env.OPENGIT_TEST_URL?.startsWith("https://127.0.0.1:")
    || !process.env.OPENGIT_TEST_CONTROL_URL?.startsWith("http://127.0.0.1:")
    || process.env.OPENGIT_TEST_ALLOW_WRITES !== "1") throw new Error("Operations tests require the disposable TLS runner.");

  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/admin/operations");
  await expect(page.getByRole("heading", { level: 1, name: "运维", exact: true })).toBeVisible();
  await expect(page.locator("main input:visible, main textarea:visible, main pre:visible")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  const dialog = page.getByRole("dialog");
  const button = (name: string) => dialog.getByRole("button", { name, exact: true });
  const repositoryInput = dialog.getByLabel("仓库", { exact: true });
  const writes: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && [operations, serviceToken].includes(new URL(request.url()).pathname)) {
      writes.push(request.postDataJSON().action);
    }
  });

  async function open(name: string) {
    await page.getByRole("button", { name, exact: true }).click();
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  }
  async function submit(label: string, status: number, path = operations) {
    const [response] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === path && r.request().method() === "POST"),
      button(label).click(),
    ]);
    expect(response.status(), label).toBe(status);
    if (label !== "准备新令牌") await expect(dialog).toHaveCount(0);
    return response;
  }

  const name = "ops-" + crypto.randomUUID();
  await open("创建备份");
  await dialog.getByLabel("备份名称").fill(name);
  await button("下一步").click();
  await expect(dialog).toContainText(name);
  await button("取消").click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toEqual([]);

  await open("创建备份");
  await expect(dialog.getByLabel("备份名称")).toHaveValue("");
  await dialog.getByLabel("备份名称").fill(name);
  await button("下一步").click();
  const backup = (await (await submit("确认创建", 201)).json()).data;
  expect(backup.name).toBe(name);
  expect(backup.manifestSha256).toMatch(/^[a-f0-9]{64}$/);

  await open("运行维护");
  await repositoryInput.fill(repository);
  await button("下一步").click();
  await expect(dialog).toContainText(repository);
  const verify = await submit("确认巡检", 200);
  expect(verify.request().postDataJSON()).toMatchObject({ repo: repository, gc: false });
  const report = (await verify.json()).data;
  expect(report).toMatchObject({ completed: "1", failed: "0", skipped: "0", gc: false });
  expect((await snapshot(page)).monitoring.lastVerify).toMatchObject({ completed: "1", finished: report.finished });

  await open("重建索引");
  await expect(repositoryInput).toHaveValue("");
  await repositoryInput.fill(repository);
  await button("下一步").click();
  await expect(dialog).toContainText(repository);
  const rebuild = await submit("确认重建", 200);
  expect(rebuild.request().postDataJSON()).toMatchObject({ repo: repository, all: false });
  const index = (await rebuild.json()).data;
  expect(index.submitted).toBe("1");
  const task = (await snapshot(page)).tasks.tasks.find(row => row.id === index.taskIds[0]);
  expect(task?.kind).toBe("search.index");
  expect(Object.keys(task!).sort()).toEqual(["attempts", "id", "kind", "state", "updated"]);
  await expect(page.getByRole("listitem").filter({ hasText: index.taskIds[0] })).toBeVisible();

  async function serviceIds() {
    const response = await page.request.get(accountTokens);
    expect(response.status()).toBe(200);
    const tokens: { name: string; service: boolean; id: string }[] = (await response.json()).data.tokens;
    return tokens.filter(token => token.service && token.name === name).map(token => token.id);
  }
  try {
    const created = await page.request.post(accountTokens, {
      headers: await proof(page), data: { repo: repository, role: "1", ttl: "600", service: true, name, scopes: ["code:read"] },
    });
    expect(created.status()).toBe(201);
    const previous = (await created.json()).data.id;
    async function prepare() {
      await open("轮换令牌");
      await dialog.getByLabel("服务令牌 ID").fill(previous);
      await dialog.getByLabel("有效期（秒）").fill("600");
      return submit("准备新令牌", 200, serviceToken);
    }
    async function expectCleared() {
      await expect(dialog).toHaveCount(0);
      expect(await page.evaluate(() => /og_[a-f0-9]{64}/.test(document.body.textContent ?? ""))).toBe(false);
    }
    for (const exit of ["cancel", "escape"]) {
      await prepare();
      await expect(button("确认轮换")).toBeDisabled();
      if (exit === "cancel") await button("取消").click();
      else await page.keyboard.press("Escape");
      await expectCleared();
      expect(await serviceIds()).toEqual([previous]);
    }
    const prepared = await prepare();
    expect(prepared.headers()["cache-control"]).toContain("no-store");
    const replacement = (await prepared.json()).data.rotation.id;
    expect(replacement !== previous).toBe(true);
    expect(await serviceIds()).toEqual([previous]);
    await expect(button("确认轮换")).toBeDisabled();
    expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth &&
      Array.from(node.querySelectorAll("code")).some(el => /^og_[a-f0-9]{64}$/.test(el.textContent ?? "")))).toBe(true);
    await dialog.getByRole("checkbox", { name: "我已安全保存新令牌" }).check();
    await submit("确认轮换", 204, serviceToken);
    await expectCleared();
    expect(await serviceIds()).toEqual([replacement]);
    expect(writes).toEqual(["backup", "maintenance", "rebuild-index", "prepare", "prepare", "prepare", "rotate"]);
  } finally {
    // 出错时也移除显示过一次性令牌的页面，再按本轮唯一名称清理仍生效的令牌。
    await page.goto("about:blank");
    for (const id of await serviceIds()) {
      const removed = await page.request.delete(accountTokens + "?id=" + encodeURIComponent(id), { headers: await proof(page) });
      expect(removed.status()).toBe(204);
    }
    expect(await serviceIds()).toEqual([]);
  }
}
