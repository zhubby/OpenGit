/**
 * [INPUT]: 演示仓库、保存查询 BFF 和浏览器中可控的分页大小。
 * [OUTPUT]: 顶栏分组与直达、跨仓保存重跑、三种模式刷新续读和失效恢复验收。
 * [POS]: P4 搜索交互回归，真实签名游标和权限另见 repositories-live.spec.ts。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { projectResources } from "../lib/search/resources";

test("projects code locations and release tag keys from resource RPC fields", () => {
  const repo = "alice/demo";
  const code = { repo, kind: "code", number: "17", path: "src/a #1.rs", snippet: "let x = 1;", summary: "code" };
  const release = { repo, kind: "release", href: "/repos/alice/demo/releases/fix/1.0" };
  const { results } = projectResources({ results: [code, release] }, "feature/demo");
  expect(results[0]).toMatchObject({
    href: "/repos/alice/demo/tree/src/a%20%231.rs?ref=feature%2Fdemo#L17", line: "17", summary: code.snippet,
  });
  expect(projectResources({ results: [code] }, "HEAD").results[0].href).toBe("/repos/alice/demo/tree/src/a%20%231.rs#L17");
  expect(projectResources({ results: [code] }, "refs/heads/feature/demo").results[0].href).toBe(results[0].href);
  expect(results[1].href).toBe(`/repos/alice/demo/releases/${Buffer.from("fix/1.0").toString("base64url")}`);
  expect(() => projectResources({ results: [{ ...code, path: "../bad" }] }, "")).toThrow();
});

test("keeps the latest header query, groups code and opens its source line", async ({ page }) => {
  await page.goto("/");
  const bar = page.getByRole("search");
  const input = bar.getByRole("textbox");
  await input.click();
  await expect(bar).toHaveAttribute("data-expanded", "true");
  await input.fill("event");
  await expect(bar.getByRole("group", { name: "Issues" })).toContainText("SSE reconnect");
  await expect(bar.getByRole("group", { name: "Merge requests" })).toContainText("Fix event replay");
  await input.fill("open_repo_stream");
  const group = bar.getByRole("group", { name: "Code", exact: true });
  const hit = group.getByRole("link", { name: /activity.rs:2/ });
  await expect(hit).toBeVisible();
  await input.fill("Terminal");
  await expect(hit).toHaveCount(0);
  const source = group.getByRole("link", { name: /terminal.tsx:1/ });
  await expect(source).toHaveAttribute("href", "/repos/alice/terminal-ui/tree/src/components/terminal.tsx#L1");
  await source.click();
  await expect(page.locator("#L1")).toContainText("export function Terminal()");
});

test("saves and reruns every selected repository and resumes the last saved results page", async ({ page }) => {
  const name = `multi-${crypto.randomUUID()}`;
  const repos = ["alice/demo", "alice/terminal-ui"];
  const path = `/api/search/saved/${name}/run`;
  await page.route(`**${path}`, async route => {
    const post = route.request().postDataJSON();
    const response = await route.fetch({ postData: { ...post, limit: 1 } });
    await route.fulfill({ response });
  });
  await page.goto("/search?q=alice&kind=repository&repo=alice%2Fdemo&repo=alice%2Fterminal-ui");
  const links = page.getByRole("region", { name: "Code search results" }).getByRole("link");
  await expect(links).toHaveCount(2);
  await page.getByLabel("Saved search name").fill(name);
  await page.getByRole("button", { name: "Save search", exact: true }).click();
  const saved = page.getByRole("button", { name: new RegExp(`^${name}`) });
  await expect(saved).toBeVisible();
  const definition = await page.request.get(`/api/search/saved/${name}`);
  expect((await definition.json()).data.search.resources.repos).toEqual(repos);
  await saved.click();
  await expect(links).toHaveCount(1);
  await expect(links.nth(0)).toHaveText(repos[0]);
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(links).toHaveText(repos);
  expect(new URL(page.url()).searchParams.getAll("repo")).toEqual(repos);
  expect(new URL(page.url()).searchParams.get("cursor")).toBe("1");
  await page.reload();
  await expect(links).toHaveText([repos[1]]);
  await page.getByRole("button", { name: "Back to first page" }).click();
  await expect(links).toHaveText([repos[0]]);
  expect(new URL(page.url()).searchParams.has("cursor")).toBe(false);
  await page.getByRole("button", { name: `Delete saved search ${name}` }).click();
  await expect(saved).toHaveCount(0);
});

for (const { query, key, region } of [
  { query: "q=stream&repo=alice/demo", key: "after", region: "Code search results" },
  { query: "q=stream&kind=code&repo=alice/demo", key: "cursor", region: "Code search results" },
  { query: "q=e&kind=symbol", key: "cursor", region: "Symbol search results" },
]) test(`restores the current page and clears pagination on another search for ${query}`, async ({ page }) => {
  await page.route("**/api/search?*", async route => {
    const url = new URL(route.request().url());
    url.searchParams.set("limit", "1");
    const response = await route.fetch({ url: url.href });
    await route.fulfill({ response });
  });
  await page.goto(`/search?${query}`);
  const links = page.getByRole("region", { name: region }).getByRole("link");
  await expect(links).toHaveCount(1);
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(links).toHaveCount(2);
  const href = await links.nth(1).getAttribute("href");
  expect(new URL(page.url()).searchParams.get(key)).toBeTruthy();
  await page.reload();
  await expect(links).toHaveCount(1);
  await expect(links.nth(0)).toHaveAttribute("href", href!);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(links.nth(0)).not.toHaveAttribute("href", href!);
  expect(new URL(page.url()).searchParams.has(key)).toBe(false);
});

test("recovers from a stale position without silently replacing the requested page", async ({ page }) => {
  await page.goto("/search?kind=symbol&q=e&cursor=stale");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("This page is no longer available");
  await page.getByRole("button", { name: "Back to first page" }).click();
  await expect(page.getByRole("region", { name: "Symbol search results" })).toContainText("Terminal");
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
});
