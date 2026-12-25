/**
 * [INPUT]: 样例代码树、搜索 BFF 和中英文搜索页面。
 * [OUTPUT]: 符号过滤、独占模式、游标分页、状态提示、保存查询切换与源码行定位回归。
 * [POS]: 多视口搜索用户路径。真实权限和提交链接另见 repositories-live.spec.ts。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";

test("symbol API intersects filters, matches only names and binds pagination to the query", async ({ request }) => {
  const get = (params: string) => request.get(`/api/search?kind=symbol&${params}`);
  for (const invalid of [
    "query=%20", "language=rust", "query=x&kind=code", "query=e&after=0", "query=e&cursor=junk",
    "query=e&name=one&name=two", "query=x&language=" + "x".repeat(129), "query=e&cursor=" + "x".repeat(4097),
  ]) expect((await get(invalid)).status(), invalid).toBe(400);
  expect((await request.get("/api/search?query=x&symbolKind=class")).status()).toBe(400);
  for (const empty of ["query=activity", "query=pub", "name=stream", "query=stream&name=Terminal", "query=e&symbolKind=class", "query=stream&path=src"]) {
    expect((await (await get(empty)).json()).data.symbols, empty).toEqual([]);
  }
  const exact = await get("name=OPEN_REPO_STREAM&language=Rust&symbolKind=FUNCTION&repo=alice/demo&revision=fix/stream-retry&path=crates/core");
  expect((await exact.json()).data).toMatchObject({
    symbols: [{ name: "open_repo_stream", kind: "function", language: "rust", line: "2", oid: "e82a45f",
      href: "/repos/alice/demo/tree/crates/core/src/activity.rs?ref=fix%2Fstream-retry#L2" }],
    truncated: false, partial: false, indexLag: false, cursor: "",
  });
  const first = (await (await get("query=E&limit=1")).json()).data;
  expect(first.truncated).toBe(true);
  expect(first.symbols[0].name).toBe("open_repo_stream");
  const cursor = encodeURIComponent(first.cursor);
  expect((await get(`query=stream&limit=1&cursor=${cursor}`)).status()).toBe(400);
  const last = (await (await get(`query=E&limit=1&cursor=${cursor}`)).json()).data;
  expect(last).toMatchObject({ symbols: [{ name: "Terminal" }], truncated: false, cursor: "" });
});

test("switches from code to symbols, refreshes exact filters and opens the declaration line", async ({ page }) => {
  await page.goto("/search?q=stream&kind=code");
  const code = page.getByRole("region", { name: "Search results" });
  const symbols = page.getByRole("region", { name: "Symbol search results" });
  const submit = page.getByRole("button", { name: "Search", exact: true });
  await expect(code).toBeVisible();
  await page.getByText("Filters", { exact: true }).click();
  await page.getByRole("checkbox", { name: "Symbols" }).check();
  await expect(code).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save search" })).toHaveCount(0);
  await page.getByLabel("Repository", { exact: true }).selectOption("alice/demo");
  await page.getByLabel("Path prefix", { exact: true }).fill("crates");
  await page.getByLabel("Branch or revision").fill("fix/stream-retry");
  await page.getByLabel("Language", { exact: true }).fill("rust");
  await page.getByLabel("Declaration type").fill("function");
  await page.getByLabel("Symbol name contains").fill("");
  await expect(submit).toBeDisabled();
  await page.getByLabel("Exact symbol name").fill("open_repo_stream");
  const query = page.waitForRequest(request => new URL(request.url()).pathname === "/api/search");
  await submit.click();
  const params = new URL((await query).url()).searchParams;
  expect(params.getAll("kind")).toEqual(["symbol"]);
  expect(params.get("name")).toBe("open_repo_stream");
  expect(params.get("symbolKind")).toBe("function");
  await expect(symbols).toContainText("pub fn open_repo_stream(");
  await page.reload();
  await expect(page.getByLabel("Language", { exact: true })).toHaveValue("rust");
  await expect(page.getByLabel("Exact symbol name")).toHaveValue("open_repo_stream");
  await expect(symbols).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await symbols.getByRole("link", { name: "open_repo_stream" }).click();
  await expect(page).toHaveURL(/activity\.rs\?ref=fix%2Fstream-retry#L2$/);
  await expect(page.locator("#L2")).toContainText("pub fn open_repo_stream(");
});

test("loads another page, separates lag from partial and clears filters on mode changes", async ({ page }) => {
  await page.route("**/api/search?*", async route => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("kind") !== "symbol") return route.continue();
    url.searchParams.set("limit", "1");
    const response = await route.fetch({ url: url.href });
    const body = await response.json();
    if (body.data?.truncated) Object.assign(body.data, { partial: true, indexLag: true });
    await route.fulfill({ response, json: body });
  });
  await page.goto("/search?kind=symbol&q=e&symbolKind=function");
  const symbols = page.getByRole("region", { name: "Symbol search results" });
  const more = page.getByRole("button", { name: "Load more" });
  await expect(symbols.getByRole("link")).toHaveCount(1);
  await expect(page.getByText(/Some repositories were searched directly in Git/)).toBeVisible();
  await expect(page.getByText(/Some declarations may be missing/)).toBeVisible();
  await more.click();
  await expect(symbols.getByRole("link")).toHaveCount(2);
  await expect(more).toHaveCount(0);
  await page.getByLabel("Declaration type").fill("class");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText("No matching symbols were found.")).toBeVisible();
  await page.getByRole("checkbox", { name: "Code", exact: true }).check();
  await expect(page.getByRole("checkbox", { name: "Symbols" })).not.toBeChecked();
  await page.getByRole("searchbox", { name: "Search OpenGit" }).fill("stream");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByRole("region", { name: "Search results" })).toBeVisible();
  expect(new URL(page.url()).searchParams.has("symbolKind")).toBe(false);
});

test("restoring a saved resource search replaces active symbol criteria", async ({ page }) => {
  const name = `search-${crypto.randomUUID()}`;
  await page.goto("/search?q=demo&kind=repository");
  const resources = page.getByRole("region", { name: "Search results" });
  await expect(resources).toContainText("alice/demo");
  await page.getByLabel("Saved search name").fill(name);
  await page.getByRole("button", { name: "Save search", exact: true }).click();
  const saved = page.getByRole("button", { name: new RegExp(`^${name}`) });
  await expect(saved).toBeVisible();
  await page.goto("/search?kind=symbol&name=Terminal&language=typescript");
  await expect(page.getByRole("region", { name: "Symbol search results" })).toContainText("Terminal");
  await saved.click();
  await expect(resources).toContainText("alice/demo");
  expect(new URL(page.url()).searchParams.getAll("kind")).toEqual(["repository"]);
  await expect(page.getByRole("searchbox", { name: "Search OpenGit" })).toHaveValue("demo");
  await page.getByRole("button", { name: `Delete saved search ${name}` }).click();
  await expect(saved).toHaveCount(0);
});

test.describe("Chinese symbols", () => {
  test.use({ locale: "zh-CN" });
  test("renders a declaration and translated controls", async ({ page }) => {
    await page.goto("/search?q=TER&kind=symbol&language=typescript");
    await expect(page.getByRole("region", { name: "符号搜索结果" })).toContainText("export function Terminal()");
    await expect(page.getByLabel("编程语言")).toHaveValue("typescript");
    await expect(page.getByRole("checkbox", { name: "符号" })).toBeChecked();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
});
