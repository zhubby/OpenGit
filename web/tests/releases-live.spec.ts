/**
 * [INPUT]: 临时 TLS OpenGit、真实 gRPC 发布与上传接口及 Web BFF。
 * [OUTPUT]: 概览只列已发布版本、含斜杠标签跳转、草稿可见性、附件字节摘要与真实浏览器下载验收。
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
test("serves the real release page and browser download at compact Chinese viewport", async ({ browser }) => {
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
    const proof = await csrf(context.request);
    const createdResponse = await context.request.post(`/api/repos/${repository}/releases`, { headers: { ...proof, "idempotency-key": randomUUID() }, data: { tag: createdTag, target: "main", name: "Browser draft", body: "Created in the browser", draft: true, prerelease: false } });
    expect(createdResponse.status(), await createdResponse.text()).toBe(201);
    const created = (await createdResponse.json()).data.release as Message;
    expect(created).toMatchObject({ tag: createdTag, draft: true });
    const uploadProof = await csrf(context.request);
    const browserFilename = "浏览器 artifact.txt";
    const uploadResponse = await context.request.post(`/api/repos/${repository}/releases/${key(createdTag)}/assets`, { headers: { ...uploadProof, "x-asset-name-b64url": Buffer.from(browserFilename).toString("base64url"), "x-asset-size": String(createdBytes.length) }, data: createdBytes });
    expect(uploadResponse.status(), await uploadResponse.text()).toBe(201);
    expect((await uploadResponse.json()).data.asset).toMatchObject({ name: browserFilename, size: String(createdBytes.length), sha256: createdDigest });
    const patchProof = await csrf(context.request);
    const publishedResponse = await context.request.patch(`/api/repos/${repository}/releases/${key(createdTag)}`, { headers: patchProof, data: { version: String(created.version), draft: false } });
    expect(publishedResponse.status(), await publishedResponse.text()).toBe(200);
    expect((await publishedResponse.json()).data.release).toMatchObject({ tag: createdTag, draft: false });
    const detail = await context.request.get(`/api/repos/${repository}/releases/${key(createdTag)}`);
    expect(detail.status()).toBe(200);
    expect((await detail.json()).data.release.assets).toEqual([expect.objectContaining({ name: browserFilename, sha256: createdDigest })]);
  } finally { await context.close(); }
});
