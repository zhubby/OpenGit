/**
 * [INPUT]: 临时 TLS OpenGit、真实 gRPC 发布与上传接口及 Web BFF。
 * [OUTPUT]: 双语弹窗创建、详情页发布、概览草稿可见性、含斜杠标签跳转和附件上传下载验收。
 * [POS]: 自有临时仓库发布读取回归，不修改已有集群数据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as grpc from "@grpc/grpc-js";
import { loadSync } from "@grpc/proto-loader";
import { expect, test, type APIRequestContext, type Browser } from "@playwright/test";

type Message = Record<string, unknown>;
type Unary = (input: Message, metadata: grpc.Metadata, options: grpc.CallOptions, callback: (error: grpc.ServiceError | null, response: Message) => void) => grpc.ClientUnaryCall;
type Upload = (metadata: grpc.Metadata, callback: (error: grpc.ServiceError | null, response: Message) => void) => grpc.ClientWritableStream<Message>;
const tokenFile = process.env.OPENGIT_TEST_TOKEN_FILE;
const readerFile = process.env.OPENGIT_TEST_READER_TOKEN_FILE;
const outsiderFile = process.env.OPENGIT_TEST_OUTSIDER_TOKEN_FILE;
const target = process.env.OPENGIT_GRPC_TARGET;
const configured = Boolean(tokenFile && readerFile && outsiderFile && target && process.env.OPENGIT_TEST_ALLOW_WRITES === "1");
if (process.env.OPENGIT_TEST_REQUIRE_LIVE === "1" && !configured) throw new Error("Release acceptance requires the disposable TLS server and identities.");
test.skip(!configured, "Requires the disposable live acceptance environment.");
const name = `web-release-${randomUUID().slice(0, 10)}`;
const repository = `alice/${name}`;
const published = "release/web-v1"; const draft = "draft/web-v2";
const filename = "中文 artifact.bin";
const bytes = Buffer.from("OpenGit 真实附件 bytes\n".repeat(16000));
const digest = createHash("sha256").update(bytes).digest("hex");
const key = (value: string) => Buffer.from(value).toString("base64url");
let rpc: grpc.Client & Record<string, Unary>;
let metadata: grpc.Metadata;
function call(method: string, input: Message) { return new Promise<Message>((resolve, reject) => rpc[method](input, metadata, { deadline: new Date(Date.now() + 10_000) }, (error, result) => error ? reject(new Error(`Fixture RPC failed with status ${error.code}.`)) : resolve(result))); }
async function upload(tag: string, value: Buffer) {
  await new Promise<void>((resolve, reject) => {
    const stream = (rpc.Upload as unknown as Upload).call(rpc, metadata, error => error ? reject(new Error(`Fixture upload failed with status ${error.code}.`)) : resolve());
    stream.write({ meta: { repo: repository, tag, name: filename, size: String(value.byteLength), sha256: createHash("sha256").update(value).digest("hex") } });
    for (let offset = 0; offset < value.length; offset += 65536) stream.write({ data: value.subarray(offset, offset + 65536) });
    stream.end();
  });
}
async function csrf(request: APIRequestContext) { const response = await request.get("/api/auth/csrf"); expect(response.status()).toBe(200); return { origin: new URL(response.url()).origin, "x-csrf-token": (await response.json()).data.token }; }
async function actor(browser: Browser, file: string, locale = "en", width = 1440) {
  const context = await browser.newContext({ baseURL: process.env.OPENGIT_TEST_URL, ignoreHTTPSErrors: true, locale, viewport: { width, height: 900 } });
  const response = await context.request.post("/api/auth/session", { headers: await csrf(context.request), data: { token: readFileSync(file, "utf8").trim() } }); expect(response.status()).toBe(200); return context;
}
test.beforeAll(async () => {
  if (!configured) return;
  const file = process.env.OPENGIT_PROTO_FILE ?? path.resolve(process.cwd(), "../proto/opengit.proto");
  const loaded = grpc.loadPackageDefinition(loadSync(file, { includeDirs: [path.dirname(file)], longs: String, defaults: true, bytes: Buffer })) as unknown as { opengit: { v1: { OpenGit: new (target: string, credentials: grpc.ChannelCredentials, options: grpc.ChannelOptions) => typeof rpc } } };
  rpc = new loaded.opengit.v1.OpenGit(target!, grpc.credentials.createSsl(readFileSync(process.env.OPENGIT_GRPC_CA_FILE!)), { "grpc.ssl_target_name_override": process.env.OPENGIT_GRPC_SERVER_NAME ?? "localhost" });
  metadata = new grpc.Metadata(); metadata.set("authorization", `Bearer ${readFileSync(tokenFile!, "utf8").trim()}`);
  await call("CreateRepository", { owner: "alice", name, branch: "main", readme: true });
  await call("SetCollaborator", { repo: repository, login: "reader", role: "1" });
  for (const tag of [published, draft]) { await call("CreateRelease", { repo: repository, tag, target: "main", name: `Real ${tag}`, body: "Real release notes", draft: true }); await upload(tag, bytes); }
  const release = await call("GetRelease", { repo: repository, tag: published }); await call("UpdateRelease", { ...release, draft: false });
});
test.afterAll(() => rpc?.close());

test("lists real published releases and restricts drafts by role", async ({ browser }) => {
  const owner = await actor(browser, tokenFile!); const reader = await actor(browser, readerFile!);
  try {
    const own = await owner.request.get(`/api/repos/${repository}/releases`); expect(own.status(), await own.text()).toBe(200); expect((await own.json()).data.releases.map((item: Message) => item.tag)).toEqual(expect.arrayContaining([published, draft]));
    const list = await reader.request.get(`/api/repos/${repository}/releases`); expect(list.status()).toBe(200); expect((await list.json()).data.releases.map((item: Message) => item.tag)).toEqual([published]);
    expect((await reader.request.get(`/api/repos/${repository}/releases/${key(draft)}`)).status()).toBe(404);
    expect((await reader.request.get(`/api/repos/${repository}/releases/${key(draft)}/assets/${key(filename)}`)).status()).toBe(404);
    expect((await reader.request.get(`/api/repos/${repository}/releases?after=0`)).status()).toBe(400);
    const page = await owner.newPage();
    await page.goto(`/repos/${repository}`);
    const sidebar = page.getByRole("complementary", { name: "Repository information" });
    await expect(sidebar).toContainText(published);
    await expect(sidebar).not.toContainText(draft);
    await sidebar.getByRole("link").filter({ hasText: published }).click();
    await expect(page).toHaveURL(`/repos/${repository}/releases/${key(published)}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Real ${published}`);
  } finally { await owner.close(); await reader.close(); }
});
test("downloads exact bytes with a safe filename and full digest", async ({ browser }) => {
  const context = await actor(browser, readerFile!);
  try {
    const path = `/api/repos/${repository}/releases/${key(published)}`;
    const detail = await context.request.get(path); expect(detail.status()).toBe(200); const release = (await detail.json()).data.release;
    expect(release.assets[0]).toMatchObject({ name: filename, sha256: digest, size: String(bytes.byteLength) }); expect(release.assets[0]).not.toHaveProperty("id");
    const response = await context.request.get(`${path}/assets/${key(filename)}`); expect(response.status()).toBe(200);
    expect(response.headers()["content-disposition"]).toContain("filename*=UTF-8''"); expect(response.headers()["content-digest"]).toContain(Buffer.from(digest, "hex").toString("base64"));
    expect(response.headers()["x-content-sha256"]).toBe(digest); expect(await response.body()).toEqual(bytes);
    expect((await context.request.get(`${path}/assets/${key("../bad")}`)).status()).toBe(400);
    expect((await context.request.get(`${path}/assets/${key("missing")}`)).status()).toBe(404);
  } finally { await context.close(); }
});
test("supports the create dialog and real downloads at compact Chinese viewport", async ({ browser }) => {
  const owner = await actor(browser, tokenFile!, "zh-CN", 320);
  try {
    const page = await owner.newPage();
    await page.setViewportSize({ width: 320, height: 560 });
    await page.goto(`/repos/${repository}/releases`);
    const create = page.getByRole("button", { name: "创建发布", exact: true });
    const dialog = page.getByRole("dialog", { name: "创建发布" });
    await create.click();
    await expect(dialog).toBeInViewport({ ratio: 1 });
    expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(create).toBeFocused();
    await create.click();
    await dialog.getByRole("button", { name: "关闭" }).click();
    await expect(create).toBeFocused();
  } finally { await owner.close(); }

  const context = await actor(browser, readerFile!, "zh-CN", 320);
  try {
    const page = await context.newPage(); await page.goto(`/repos/${repository}/releases/${key(published)}`);
    await expect(page.locator("h1")).toContainText(`Real ${published}`); await expect(page.getByText(digest, { exact: false })).toBeVisible();
    const downloadEvent = page.waitForEvent("download"); await page.getByRole("link", { name: "下载", exact: true }).click(); const download = await downloadEvent;
    expect(download.suggestedFilename()).toBe(filename); expect(await download.failure()).toBeNull(); expect(readFileSync((await download.path())!)).toEqual(bytes);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally { await context.close(); }
});
test("rejects anonymous and outsider release reads without leaking assets", async ({ browser, request }) => {
  expect((await request.get(`/api/repos/${repository}/releases`)).status()).toBe(401);
  const context = await actor(browser, outsiderFile!);
  try {
    for (const suffix of ["", `/${key(published)}`, `/${key(published)}/assets/${key(filename)}`]) { const response = await context.request.get(`/api/repos/${repository}/releases${suffix}`); expect(response.status()).toBe(404); expect(await response.text()).not.toContain(filename); }
  } finally { await context.close(); }
});

test("creates, uploads and publishes a release through the browser BFF", async ({ browser }) => {
  const context = await actor(browser, tokenFile!, "en", 1440);
  const createdTag = `browser/${randomUUID().slice(0, 8)}`;
  const createdBytes = Buffer.from("browser release upload\n".repeat(200));
  const createdDigest = createHash("sha256").update(createdBytes).digest("hex");
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    const api = `/api/repos/${repository}/releases`;
    const detailPath = `${api}/${key(createdTag)}`;
    const browserFilename = "浏览器 artifact.txt";
    await page.goto(`/repos/${repository}/releases`);
    const create = page.getByRole("button", { name: "Create release", exact: true });
    const dialog = page.getByRole("dialog", { name: "Create release" });
    const tag = dialog.getByRole("textbox", { name: "Tag", exact: true });
    const title = dialog.getByRole("textbox", { name: "Title", exact: true });
    const submit = dialog.getByRole("button", { name: "Create release", exact: true });
    await expect(page.getByRole("form", { name: "Create release" })).toHaveCount(0);
    await create.click();
    await expect(tag).toBeFocused();
    await tag.fill("discard");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(create).toBeFocused();

    await create.click();
    await expect(tag).toHaveValue("");
    await tag.fill(createdTag);
    await title.fill("版".repeat(81)); // 243 个 UTF-8 字节，超过 BFF 的 240 字节标题上限。
    await dialog.getByRole("textbox", { name: "Release notes" }).fill("Created in the browser");
    await expect(dialog.getByRole("checkbox", { name: "DRAFT" })).toBeChecked();
    await submit.click();
    await expect(dialog.getByRole("alert")).toContainText("Check the release fields");
    await expect(tag).toHaveValue(createdTag);
    await title.fill("Browser draft");
    await dialog.getByLabel("Asset upload").setInputFiles({ name: browserFilename, mimeType: "text/plain", buffer: createdBytes });
    const [creation, upload] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith(api) && response.request().method() === "POST"),
      page.waitForResponse(response => response.url().endsWith(`${detailPath}/assets`) && response.request().method() === "POST"),
      submit.click(),
    ]);
    expect(creation.status()).toBe(201);
    expect(upload.status()).toBe(201);
    await expect(page).toHaveURL(`/repos/${repository}/releases/${key(createdTag)}`);
    await expect(dialog).toHaveCount(0);
    const expected = {
      tag: createdTag, title: "Browser draft", body: "Created in the browser",
      assets: [{ name: browserFilename, size: String(createdBytes.length), sha256: createdDigest }],
    };
    const created = await context.request.get(detailPath);
    expect(created.status()).toBe(200);
    expect((await created.json()).data.release).toMatchObject({ ...expected, draft: true });
    const editor = page.getByRole("form", { name: "Edit release" });
    await expect(editor.getByRole("textbox", { name: "Tag", exact: true })).toBeDisabled();
    const draft = editor.getByRole("checkbox", { name: "DRAFT" });
    await draft.uncheck();
    await expect(draft).not.toBeChecked();
    const [publication] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith(detailPath) && response.request().method() === "PATCH"),
      editor.getByRole("button", { name: "Save release" }).click(),
    ]);
    expect(publication.status()).toBe(200);
    await expect(editor.getByRole("status")).toHaveText("Release saved.");
    const detail = await context.request.get(detailPath);
    expect(detail.status()).toBe(200);
    expect((await detail.json()).data.release).toMatchObject({ ...expected, draft: false });
  } finally { await context.close(); }
});
