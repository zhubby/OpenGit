/**
 * [INPUT]: 真实管理员会话、临时部署接口和只在隔离套件中可用的重启控制端。
 * [OUTPUT]: 核对两套版本、四组写入、冲突回读、草稿保留、证书与对外地址重启生效和恢复默认值。
 * [POS]: 仅由管理验收调用，检查完成后恢复独立进程的初始配置。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import type { DeploymentSettings } from "../../lib/admin/deployment";

export async function checkDeployment(page: Page, endpoint: string, { control, proof, noSecrets }: {
  control: (action: string) => Promise<unknown>;
  proof: (request: APIRequestContext) => Promise<Record<string, string>>;
  noSecrets: (value: unknown) => void;
}) {
  if (!process.env.OPENGIT_TEST_URL?.startsWith("https://127.0.0.1:")
    || !process.env.OPENGIT_TEST_CONTROL_URL?.startsWith("http://127.0.0.1:")
    || process.env.OPENGIT_TEST_ALLOW_WRITES !== "1") throw new Error("Requires the disposable TLS runner.");
  const request = page.request;
  async function read(): Promise<DeploymentSettings> {
    const response = await request.get(endpoint);
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toContain("no-store");
    const { data } = await response.json();
    noSecrets(data);
    expect(JSON.stringify(data)).not.toMatch(/BEGIN (?:CERTIFICATE|.*PRIVATE KEY)|key\.pem|cert\.pem|session\.sqlite|tls\.key/);
    return data;
  }
  const form = (section: string) => page.locator("#deployment-" + section);
  async function save(section: string, status = 200) {
    const button = form(section).locator("[type=submit]");
    const response = page.waitForResponse(r => new URL(r.url()).pathname === endpoint && r.request().method() === "PATCH");
    await button.click();
    expect((await response).status()).toBe(status);
    if (status === 200) {
      await expect(form(section).locator("fieldset")).toBeEnabled();
      await expect(button).toBeDisabled();
    }
  }
  const initial = await read();
  expect(initial.core).toMatchObject({ inheritWebhooks: true, storageReady: true, backupConfigured: true,
    webhookOrigins: [process.env.OPENGIT_TEST_WEBHOOK_ORIGIN], runtime: { tlsEnabled: true, tlsProfiles: ["next"] } });
  expect(initial.web).toMatchObject({ restrictImports: false, sessionKeyConfigured: true });
  await page.goto("/admin/settings?section=deployment");
  const hooks = form("webhooks").getByRole("checkbox");
  const restrict = form("imports").getByRole("checkbox");
  const profile = form("network").getByRole("combobox");
  const gitHttp = page.locator("#gitHttpOrigin");
  const gitSsh = page.locator("#gitSshPort");
  const external = "https://clone.example.org:9443";
  await gitHttp.fill(external);
  await hooks.uncheck();
  await page.locator("#webhookOrigins").fill("https://CI.internal:443/");
  await save("webhooks");
  await expect(gitHttp).toHaveValue(external);
  await expect(page.locator("#webhookOrigins")).toHaveValue("https://ci.internal");
  expect((await read()).web.revision).toBe(initial.web.revision);
  await restrict.check();
  await page.locator("#importOrigins").fill("https://git.example.org");
  // 另一个管理员先保存，旧草稿不能覆盖新版本，也不能误丢对外地址草稿。
  const changed = await request.patch(endpoint, { headers: await proof(request), data: {
    section: "imports", revision: initial.web.revision, restrictImports: true, importOrigins: [],
  } });
  expect(changed.status()).toBe(200);
  await save("imports", 409);
  await expect(page.locator("#importOrigins")).toHaveValue("https://git.example.org");
  await form("imports").getByRole("button", { name: "Reload settings" }).click();
  await expect(page.locator("#importOrigins")).toHaveValue("");
  await expect(gitHttp).toHaveValue(external);
  await page.locator("#importOrigins").fill("https://git.example.org");
  await save("imports");
  await profile.click();
  await form("network").getByRole("option", { name: "next" }).click();
  await gitSsh.fill(String(initial.core.runtime.active.gitSshPort));
  await save("network");
  await save("origins");
  const pending = await read();
  expect(pending.core).toMatchObject({ webhookOrigins: ["https://ci.internal"], inheritWebhooks: false,
    network: { tlsProfile: "next", gitSshPort: initial.core.runtime.active.gitSshPort } });
  expect(pending.web).toMatchObject({ restrictImports: true, importOrigins: ["https://git.example.org"], gitHttpOrigin: external });
  expect(pending.core.runtime.applied).toEqual(initial.core.runtime.applied);
  expect(pending.web.active).toEqual(initial.web.active);
  await page.reload();
  await expect(page.locator("#gitHttpOrigin-status")).toContainText("After restart · " + external);
  await expect(page.locator("#tls-profile-status")).toContainText("After restart · next");
  await control("restart-opengit");
  await control("restart-web");
  const active = await read();
  expect(active.core.runtime.applied).toEqual(pending.core.network);
  expect(active.core.runtime.active.tlsProfile).toBe("next");
  expect(active.web.active.gitHttpOrigin).toBe(external);
  expect(active.web.restrictImports).toBe(true);
  await page.reload();
  await expect(page.locator("#gitHttpOrigin-status")).toHaveText("In use · " + external);
  await expect(page.locator("#tls-profile-status")).toHaveText("In use · next");
  await hooks.check();
  await save("webhooks");
  await page.locator("#importOrigins").fill("");
  await restrict.uncheck();
  await save("imports");
  await profile.click();
  await form("network").getByRole("option", { name: "Deployment default" }).click();
  await gitSsh.fill("");
  await save("network");
  await gitHttp.fill("");
  await save("origins");
  await control("restart-opengit");
  await control("restart-web");
  const restored = await read();
  expect(restored.core).toEqual({ ...initial.core, revision: restored.core.revision });
  expect(restored.web).toEqual({ ...initial.web, revision: restored.web.revision });
}
