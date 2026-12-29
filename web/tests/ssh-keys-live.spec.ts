/**
 * [INPUT]: 一次性 TLS OpenGit、两个独立账号、回环 HTTPS 和 SSH 服务及临时 Ed25519 密钥。
 * [OUTPUT]: 本人密钥管理及操作通知、三视口交互、通过代码短路由复制两种地址并真实克隆、SSH 鉴权、秒级到期与撤销回归。
 * [POS]: 仅在隔离 runner 运行，浏览器只接收临时公钥，私钥仅由本机 SSH 客户端使用。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { PersonalSshKey } from "../lib/account/ssh-keys";
import { captureClipboard } from "./helpers/clipboard";

const api = "/api/account/ssh-keys";
const owner = process.env.OPENGIT_TEST_TOKEN_FILE;
const outsider = process.env.OPENGIT_TEST_OUTSIDER_TOKEN_FILE;
const ssh = process.env.OPENGIT_TEST_SSH_ADDRESS ?? "";
const directory = process.env.OPENGIT_TEST_SSH_DIRECTORY;
const repository = process.env.OPENGIT_TEST_REPO;
const report = process.env.OPENGIT_TEST_SSH_REPORT;
const configured = Boolean(owner && outsider && directory && repository && /^127\.0\.0\.1:\d+$/.test(ssh)
  && process.env.OPENGIT_TEST_CONTROL_URL && process.env.OPENGIT_TEST_ALLOW_WRITES === "1");
if (process.env.OPENGIT_TEST_REQUIRE_EXTENDED === "1" && !configured) throw new Error("SSH acceptance requires the disposable TLS runner with local SSH.");
const publicKey = configured ? readFileSync(path.join(directory!, "client.pub"), "utf8").trim() : "";
const encoded = publicKey.split(" ")[1] ?? "";
const fingerprint = "SHA256:" + createHash("sha256").update(Buffer.from(encoded, "base64")).digest("base64").replace(/=+$/, "");
const input = { title: "Laptop", publicKey };
const privateMarker = "-----BEGIN OPENSSH PRIVATE KEY-----";

async function proof(request: APIRequestContext) {
  const response = await request.get("/api/auth/csrf");
  expect(response.status()).toBe(200);
  return { origin: new URL(response.url()).origin, "x-csrf-token": (await response.json()).data.token };
}

async function login(request: APIRequestContext, tokenFile = owner!) {
  const token = readFileSync(tokenFile, "utf8").trim();
  const response = await request.post("/api/auth/session", { headers: await proof(request), data: { token } });
  expect(response.status()).toBe(200);
  return proof(request);
}

async function list(request: APIRequestContext): Promise<PersonalSshKey[]> {
  const response = await request.get(api);
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toContain("private");
  expect(response.headers()["cache-control"]).toContain("no-store");
  expect((await response.text()).includes(encoded)).toBe(false);
  return (await response.json()).data.keys;
}

const sshUrl = `ssh://git@${ssh}/${repository}.git`;
const gitEnv = {
  PATH: process.env.PATH, NODE_ENV: process.env.NODE_ENV, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0",
  GIT_SSH_COMMAND: "ssh -F /dev/null -i ./client -o IdentitiesOnly=yes -o IdentityAgent=none -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=./known_hosts -o ConnectTimeout=5",
};

function git(args: string[], env: NodeJS.ProcessEnv = gitEnv) {
  return promisify(execFile)("git", args, { cwd: directory, env, timeout: 12_000 });
}

async function checkSsh(allowed: boolean) {
  const result = git(["ls-remote", sshUrl, "refs/heads/main"]);
  if (allowed) expect((await result).stdout).toMatch(/^[a-f0-9]{40}\s+refs\/heads\/main$/m);
  else await expect(result).rejects.toMatchObject({ stderr: expect.stringContaining("Permission denied") });
}

async function cloneFromCodePage(page: Page) {
  const origin = process.env.OPENGIT_GIT_HTTP_ORIGIN;
  if (!origin || !/^https:\/\/127\.0\.0\.1:\d+$/.test(origin) || !process.env.OPENGIT_GRPC_CA_FILE) {
    throw new Error("Clone acceptance requires the disposable HTTPS endpoint and CA.");
  }
  await page.goto(`/${repository}/tree`);
  await page.getByRole("button", { name: "Clone", exact: true }).click();
  const copied = await captureClipboard(page);
  async function copyUrl(protocol: string) {
    const label = protocol + " clone URL";
    const displayed = await page.getByRole("textbox", { name: label, exact: true }).inputValue();
    await page.getByRole("button", { name: "Copy " + label, exact: true }).click();
    const address = await copied();
    expect(address === displayed).toBe(true);
    return address;
  }
  const https = await copyUrl("HTTPS");
  const sshAddress = await copyUrl("SSH");
  // 先比对回环地址，再只把令牌传给 HTTPS 克隆进程。错误日志不得带出页面中意外拼入的凭据。
  expect(https === `${origin}/${repository}.git`).toBe(true);
  expect(sshAddress === sshUrl).toBe(true);
  const token = readFileSync(owner!, "utf8").trim();
  await git(["-c", "http.followRedirects=false", "clone", "--no-checkout", "--branch", "main", https, "https-copy"], {
    ...gitEnv, GIT_SSL_CAINFO: process.env.OPENGIT_GRPC_CA_FILE,
    GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.extraHeader",
    GIT_CONFIG_VALUE_0: "Authorization: Basic " + Buffer.from("alice:" + token).toString("base64"),
  });
  await git(["clone", "--no-checkout", "--branch", "main", sshAddress, "ssh-copy"]);
  const head = (await git(["-C", "https-copy", "rev-parse", "refs/heads/main"])).stdout.trim();
  expect(head).toMatch(/^[a-f0-9]{40}$/);
  expect((await git(["-C", "ssh-copy", "rev-parse", "refs/heads/main"])).stdout.trim()).toBe(head);
}

test.describe("personal SSH keys", () => {
  test.use({ ignoreHTTPSErrors: process.env.OPENGIT_TEST_HTTPS === "true" });
  test.skip(!configured, "Requires disposable TLS and SSH endpoints.");

  test("requires a session, CSRF and a single Ed25519 public key with strict fields", async ({ page }) => {
    const request = page.request;
    await page.goto("/account/ssh-keys");
    await expect(page).toHaveURL(/\/login$/);
    expect((await request.get(api)).status()).toBe(401);
    expect((await request.post(api, { headers: await proof(request), data: input })).status()).toBe(401);
    const headers = await login(request);
    expect((await request.get(api + "?login=outsider")).status()).toBe(400);
    expect((await request.post(api, { headers: { origin: headers.origin }, data: input })).status()).toBe(403);
    expect((await request.post(api, { headers: { ...headers, origin: "https://invalid.example" }, data: input })).status()).toBe(403);
    for (const data of [
      {}, { ...input, repo: repository }, { ...input, login: "outsider" }, { ...input, title: " " }, { ...input, title: "机".repeat(43) },
      { ...input, publicKey: privateMarker }, { ...input, publicKey: publicKey + "\n" + publicKey },
      { ...input, publicKey: "ssh-rsa " + encoded }, { ...input, publicKey: "ssh-ed25519 " + "A".repeat(68) },
      { ...input, publicKey: publicKey + "x".repeat(4096) },
    ]) {
      const response = await request.post(api, { headers, data });
      expect(response.status()).toBe(400);
      expect((await response.text()).includes(encoded)).toBe(false);
    }
    expect((await request.post(api, { headers, data: { ...input, title: "x".repeat(9000) } })).status()).toBe(413);
    expect(await list(request)).toEqual([]);
  });

  test("isolates accounts, rejects duplicate fingerprints and enforces SSH expiration and renewal", async ({ request, page }) => {
    const headers = await login(request);
    const other = page.request;
    const otherHeaders = await login(other, outsider);
    const created = await request.post(api, { headers, data: input });
    expect(created.status()).toBe(201);
    expect((await created.text()).includes(encoded)).toBe(false);
    const key = (await created.json()).data.key as PersonalSshKey;
    expect(key).toEqual({ id: expect.stringMatching(/^[0-9a-f]{32}$/), title: input.title, fingerprint, created: expect.any(Number), lastUsed: 0, expires: 0 });
    const route = api + "/" + key.id;
    try {
      expect(await list(request)).toEqual([key]);
      expect(await list(other)).toEqual([]);
      const duplicate = await request.post(api, { headers, data: { title: "Other", publicKey: publicKey + " copy" } });
      expect(duplicate.status()).toBe(409);
      expect((await duplicate.text()).includes(encoded)).toBe(false);
      expect((await other.patch(route, { headers: otherHeaders, data: { expires: 0 } })).status()).toBe(404);
      expect((await other.delete(route, { headers: otherHeaders })).status()).toBe(404);
      expect((await request.patch(route, { data: { expires: 0 } })).status()).toBe(403);
      expect((await request.delete(route)).status()).toBe(403);
      expect((await request.delete(route, { headers, data: { login: "outsider" } })).status()).toBe(400);
      expect((await request.delete(api + "/bad", { headers })).status()).toBe(400);
      for (const data of [{ expires: -1 }, { expires: 1 }, { expires: "0" }, { expires: 0.5 }, { expires: 253402300800 }, { expires: 0, repo: repository }]) {
        expect((await request.patch(route, { headers, data })).status()).toBe(400);
      }
      expect(await list(request)).toEqual([key]);
      const expires = Math.ceil(Date.now() / 1000) + 3;
      const changed = await request.patch(route, { headers, data: { expires } });
      expect(changed.status()).toBe(200);
      expect((await changed.json()).data.key).toEqual({ ...key, expires });
      expect(await list(request)).toEqual([{ ...key, expires }]);
      await expect.poll(() => Math.floor(Date.now() / 1000), { timeout: 7000 }).toBeGreaterThanOrEqual(expires);
      await checkSsh(false);
      expect((await request.patch(route, { headers, data: { expires: 0 } })).status()).toBe(200);
      expect((await list(request))[0].expires).toBe(0);
      await checkSsh(true);
    } finally {
      expect((await request.delete(route, { headers })).status()).toBe(204);
    }
    expect(await list(request)).toEqual([]);
  });

  test("manages a key at three widths and clones the code page URLs over HTTPS and SSH", async ({ page, browser }) => {
    const request = page.request;
    await login(request);
    await page.goto("/account/preferences");
    const link = page.getByRole("link", { name: "SSH keys", exact: true });
    await link.click();
    await expect(page).toHaveURL(/\/account\/ssh-keys$/);
    await expect(link).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("SSH keys");
    await expect(page).toHaveTitle("SSH keys · OpenGit");
    const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
    const fits = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const title = "Workstation-" + "x".repeat(75);
    await page.setViewportSize({ width: 320, height: 640 });
    await click("New SSH key");
    await page.getByLabel("Title", { exact: true }).fill(title);
    const field = page.getByLabel("Public key", { exact: true });
    const writes: string[] = [];
    page.on("request", req => { if (req.url().endsWith(api) && req.method() === "POST") writes.push(req.method()); });
    await field.fill(privateMarker);
    await click("Add SSH key");
    await expect(page.getByRole("form").getByRole("alert")).toContainText("OpenSSH");
    expect(writes).toHaveLength(0);
    await fits();
    await field.fill(publicKey);
    await click("Add SSH key");
    const notice = page.locator('[data-notify="success"]');
    await expect(notice).toHaveText("SSH key added.");
    await fits();
    const row = page.getByRole("listitem").filter({ hasText: title });
    await expect(row.locator("code")).toHaveText(fingerprint);
    expect(writes).toHaveLength(1);
    await checkSsh(true);
    const codePage = await page.context().newPage();
    try { await cloneFromCodePage(codePage); } finally { await codePage.close(); }
    const [key] = await list(request);
    expect(key.lastUsed).toBeGreaterThanOrEqual(key.created);
    await page.reload();
    await expect(row.locator("code")).toHaveText(fingerprint);
    expect((await page.content()).includes(encoded)).toBe(false);
    for (const [width, height] of [[1440, 900], [390, 844], [320, 640]]) {
      await page.setViewportSize({ width, height });
      await fits();
      if (report) await page.screenshot({ path: path.join(report, "ssh-keys-" + width + ".png"), fullPage: true });
    }
    await click("Edit expiration");
    const expiry = page.getByLabel(/^Expires at/);
    await expiry.fill("2020-01-01T00:00");
    await click("Save expiration");
    await expect(page.getByRole("form").getByRole("alert")).toContainText("future");
    await fits();
    const future = new Date(Date.now() + 86_400_000).toISOString().slice(0, 16) + ":37";
    await expiry.fill(future);
    await click("Save expiration");
    await expect(notice).toHaveText("Expiration updated.");
    await expect(expiry).toBeHidden();
    expect((await list(request))[0].expires).toBe(Date.parse(future + "Z") / 1000);
    const chinese = await browser.newContext({ baseURL: process.env.OPENGIT_TEST_URL, locale: "zh-CN", viewport: { width: 320, height: 640 }, ignoreHTTPSErrors: true });
    try {
      await login(chinese.request);
      const compact = await chinese.newPage();
      await compact.goto("/account/ssh-keys");
      await expect(compact.getByRole("heading", { level: 1 })).toHaveText("SSH 密钥");
      await expect(compact.locator("li code")).toHaveText(fingerprint);
      expect(await compact.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (report) await compact.screenshot({ path: path.join(report, "ssh-keys-zh-320.png"), fullPage: true });
    } finally { await chinese.close(); }
    await click("Edit expiration");
    await expect(expiry).toHaveValue(future);
    await expiry.fill("");
    await click("Save expiration");
    await expect(row).toContainText("Never expires");
    expect((await list(request))[0].expires).toBe(0);
    await click("Delete");
    await click("Cancel");
    await expect(row).toBeVisible();
    await click("Delete");
    await fits();
    await click("Delete key");
    await expect(notice).toHaveText("SSH key deleted.");
    await expect(row).toHaveCount(0);
    expect(await list(request)).toEqual([]);
    await checkSsh(false);
  });
});
