/**
 * [INPUT]: 真实 Web 静态字体、已提交的完整 Unicode 分片及受控浏览器下载故障。
 * [OUTPUT]: 分片缓存头与刷新复用、字体回退时的全局搜索跳转、成功选字、等宽格、原文选择、缩放和 CLS 证据。
 * [POS]: 可在普通 Chromium 回归或独立多引擎字体配置下运行，不需要真实账号。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";

type Shard = { file: string; sha256: string; bytes: number; characters: number; unicodeRange: string };
type FontManifest = { release: string; cssSha256: string; fonts: Array<{ family: string; characters: number; cmapSha256: string; shards: Shard[] }>; licenses: Record<string, string> };
const assets = resolve(__dirname, "../public/fonts/fusion-pixel");
const manifest = JSON.parse(readFileSync(resolve(assets, "manifest.json"), "utf8")) as FontManifest;
const digest = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const sample = "0O 1lI {}[]()<> '\" ` / \\ = != == => -> 中文ＡＢ，。┌─┐ 😀 𰻞";
const code = "let value = 10;\n\t// 中文注释\nconst braces = '{}[]()';";
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = "1";

test.use({ locale: "en" });

async function evidence(page: Page, info: TestInfo, label: string) {
  const path = info.outputPath(`${label}.png`);
  await page.screenshot({ path, animations: "disabled", fullPage: true });
  await info.attach(label, { path, contentType: "image/png" });
}

async function installSamples(page: Page) {
  // Prove React handles input before inserting the test-only sample.
  const search = page.getByRole("textbox", { name: "Search OpenGit" });
  const clear = page.getByRole("button", { name: "Clear search", exact: true });
  await expect.poll(async () => {
    await search.fill("");
    await search.fill("font-hydration-check");
    return clear.isVisible();
  }).toBe(true);
  await clear.click();
  await expect(search).toHaveValue("");
  await page.evaluate(({ sample, code }) => {
    const box = document.createElement("section");
    box.id = "font-evidence";
    box.style.cssText = "padding:16px;border:1px solid #3b5a4a;background:#101816;color:#e0ece5;max-width:100%;overflow:hidden";
    const title = document.createElement("p");
    title.textContent = sample;
    title.style.cssText = 'font-family:"OpenGit Fusion UI",system-ui,sans-serif;font-size:14px;line-height:24px;overflow-wrap:anywhere';
    title.dataset.fontSample = "ui";
    const codeNode = document.createElement("pre");
    codeNode.textContent = code;
    codeNode.dataset.fontSample = "mono";
    codeNode.tabIndex = 0;
    codeNode.style.cssText = 'font-family:"OpenGit Fusion Mono",monospace;font-size:12px;line-height:24px;font-synthesis:none;font-kerning:none;font-variant-ligatures:none;letter-spacing:0;tab-size:4;overflow:auto;white-space:pre';
    box.append(title, codeNode);
    document.querySelector("main")!.prepend(box);
  }, { sample, code });
}

async function readyFonts(page: Page) {
  return page.evaluate(async () => {
    await Promise.all([
      document.fonts.load('14px "OpenGit Fusion UI"', "OpenGit 中文 한글"),
      document.fonts.load('12px "OpenGit Fusion Mono"', "OpenGit 中文ＡＢ"),
    ]);
    await document.fonts.ready;
    return Array.from(document.fonts).filter(font => font.family.includes("OpenGit Fusion") && font.status === "loaded").map(font => ({ family: font.family, status: font.status, range: font.unicodeRange }));
  });
}

test("pinned font shards retain full Unicode coverage and source licenses", () => {
  expect(manifest.release).toBe("2026.11.10");
  expect(digest(readFileSync(resolve(__dirname, "../app/fonts.css")))).toBe(manifest.cssSha256);
  const files: string[] = [];
  for (const font of manifest.fonts) {
    const points = new Set<number>();
    for (const shard of font.shards) {
      const data = readFileSync(resolve(assets, shard.file));
      expect(data.length).toBe(shard.bytes);
      expect(digest(data)).toBe(shard.sha256);
      expect(shard.file.endsWith(`-${shard.sha256.slice(0, 12)}.woff2`)).toBe(true);
      files.push(shard.file);
      for (const range of shard.unicodeRange.split(",")) {
        const [first, last = first] = range.replace("U+", "").split("-").map(point => parseInt(point, 16));
        for (let value = first; value <= last; value++) {
          if (points.has(value)) throw new Error(`Overlapping shard for U+${value.toString(16)}`);
          points.add(value);
        }
      }
    }
    expect(points.size).toBe(font.characters);
    expect(digest([...points].sort((a, b) => a - b).join(","))).toBe(font.cmapSha256);
  }
  expect(readdirSync(assets).filter(file => file.endsWith(".woff2")).sort()).toEqual(files.sort());
  for (const [file, hash] of Object.entries(manifest.licenses)) expect(digest(readFileSync(resolve(assets, file)))).toBe(hash);
  expect(readFileSync(resolve(assets, "OFL.txt"), "utf8")).toContain("SIL OPEN FONT LICENSE Version 1.1");
});

test("only fingerprinted Fusion Pixel shards receive immutable caching", async ({ request }) => {
  const root = "/fonts/fusion-pixel/";
  for (const { shards } of manifest.fonts) {
    for (const { file } of shards) {
      const response = await request.head(root + file);
      expect(response.status(), file).toBe(200);
      expect(response.headers()["cache-control"], file).toBe("public, max-age=31536000, immutable");
    }
  }
  for (const file of ["manifest.json", "OFL.txt", "fusion-ui-latin-000000000000.woff2"]) {
    const response = await request.head(root + file);
    expect(response.status(), file).toBe(file.endsWith(".woff2") ? 404 : 200);
    expect(response.headers()["cache-control"] ?? "", file).not.toMatch(/immutable|max-age=31536000/);
  }
});

test("ordinary reload reuses cached font shards without revalidation", async ({ page }) => {
  // 请求拦截会禁用 HTTP 缓存。Firefox 复用已加载的字体时可能不生成资源计时记录。
  const networkFonts = () => page.evaluate(() => performance.getEntriesByType("resource")
    .filter(entry => entry.name.endsWith(".woff2") && (entry as PerformanceResourceTiming).transferSize > 0)
    .map(entry => entry.name));
  await page.goto("/");
  const cold = await readyFonts(page);
  expect(cold.length).toBeGreaterThan(0);
  expect((await networkFonts()).length).toBeGreaterThan(0);
  await page.reload();
  expect(await readyFonts(page)).toEqual(cold);
  expect(await networkFonts()).toEqual([]);
});

test("delayed fonts paint fallback and allow search before successful swap", async ({ page }, info) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const requests: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*.woff2", async route => {
    requests.push(route.request().url());
    await gate;
    await route.continue();
  });
  try {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await installSamples(page);
    const search = page.getByRole("textbox", { name: "Search OpenGit" });
    await expect(search).toBeEditable();
    await search.fill("font-download-check");
    await expect(search).toHaveValue("font-download-check");
    await expect(page.locator("[data-font-sample=ui]")).toBeVisible();
    await expect.poll(() => requests.length).toBeGreaterThan(0);
    const before = await page.evaluate(() => ({
      status: document.fonts.status,
      loaded: Array.from(document.fonts).filter(font => font.family.includes("OpenGit Fusion") && font.status === "loaded").length,
      preload: document.querySelectorAll('link[rel="preload"][as="font"]').length,
    }));
    expect(before.loaded).toBe(0);
    expect(before.preload).toBe(0);
    await evidence(page, info, "fallback-during-font-download");
  } finally { release(); }
  const loaded = await readyFonts(page);
  expect(loaded.some(font => font.family.includes("UI"))).toBe(true);
  expect(loaded.some(font => font.family.includes("Mono"))).toBe(true);
  await evidence(page, info, "fusion-after-font-download");
  expect(errors).toEqual([]);
  await info.attach("font-requests", { body: JSON.stringify({ requests, loaded }, null, 2), contentType: "application/json" });
});

test("font request failure keeps text visible and navigation usable", async ({ page }, info) => {
  await page.route("**/*.woff2", route => route.abort("failed"));
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await installSamples(page);
  await expect(page.locator("[data-font-sample=mono]")).toContainText("中文注释");
  const search = page.getByRole("textbox", { name: "Search OpenGit" });
  await search.fill("test");
  await expect(search).toHaveValue("test");
  await expect.poll(() => page.evaluate(() => Array.from(document.fonts).filter(font => font.family.includes("OpenGit Fusion") && font.status === "error").length)).toBeGreaterThan(0);
  await search.press("Escape");
  await expect(page.getByText("No results found.")).toBeHidden();
  await search.fill("demo");
  await search.press("Enter");
  await expect(page).toHaveURL(/\/search\?q=demo$/);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await evidence(page, info, "font-failure-fallback");
});

test("loaded mono is single and double width while source selection preserves tabs", async ({ page }, info) => {
  await page.goto("/repos/alice/demo");
  await readyFonts(page);
  await installSamples(page);
  await expect(page.locator("[data-font-sample=mono]")).toBeVisible();
  const metrics = await page.evaluate(() => {
    const node = document.querySelector<HTMLElement>('[data-font-sample="mono"]')!;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d")!;
    context.font = '12px "OpenGit Fusion Mono"';
    context.fontKerning = "none";
    const width = (text: string) => context.measureText(text).width;
    const ascii = Array.from({ length: 95 }, (_, index) => String.fromCharCode(index + 32));
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const selected = selection.toString();
    const styles = getComputedStyle(node);
    return {
      widths: ascii.map(width), latin: width("AAAA"), cjk: width("中文"), fullwidth: width("ＡＢ"),
      selected, tabSize: styles.tabSize, synthesis: styles.fontSynthesis,
      bodyFamily: getComputedStyle(document.body).fontFamily,
      sourceFamily: getComputedStyle(document.querySelector("code")!).fontFamily,
    };
  });
  for (const width of metrics.widths) expect(Math.abs(width - 6)).toBeLessThan(0.1);
  expect(Math.abs(metrics.latin - metrics.cjk)).toBeLessThan(0.1);
  expect(Math.abs(metrics.latin - metrics.fullwidth)).toBeLessThan(0.1);
  expect(metrics.selected).toBe(code);
  expect(metrics.tabSize).toBe("4");
  expect(metrics.synthesis).toBe("none");
  expect(metrics.bodyFamily).toContain("OpenGit Fusion UI");
  expect(metrics.sourceFamily).toContain("OpenGit Fusion Mono");
  await evidence(page, info, "mono-grid-and-source-selection");
  await info.attach("metrics", { body: JSON.stringify(metrics, null, 2), contentType: "application/json" });
});

test("pixel font remains readable under layout scaling with bounded cold and delayed swap shift", async ({ page }, info) => {
  const resources: Array<{ url: string; bytes: number }> = [];
  page.on("response", async response => {
    if (response.url().endsWith(".woff2")) resources.push({ url: response.url(), bytes: (await response.body().catch(() => Buffer.alloc(0))).length });
  });
  await page.addInitScript(() => {
    const state = { supported: PerformanceObserver.supportedEntryTypes.includes("layout-shift"), value: 0, entries: [] as unknown[] };
    Object.assign(window, { fontLayoutShift: state });
    if (state.supported) new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        const shift = entry as PerformanceEntry & { hadRecentInput: boolean; value: number; sources?: Array<{ node?: Node; previousRect: DOMRectReadOnly; currentRect: DOMRectReadOnly }> };
        if (!shift.hadRecentInput) {
          state.value += shift.value;
          state.entries.push({ value: shift.value, sources: shift.sources?.map(source => ({
            node: source.node instanceof Element ? source.node.outerHTML.slice(0, 240) : source.node?.nodeName,
            previous: source.previousRect.toJSON(), current: source.currentRect.toJSON(),
          })) });
        }
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
  const paintedFonts = () => page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  const readShift = () => page.evaluate(() => (window as unknown as { fontLayoutShift: { supported: boolean; value: number; entries: unknown[] } }).fontLayoutShift);
  const rectangles = () => page.evaluate(() => Array.from(document.querySelectorAll("header, .repo-actions, main > nav, main article, main article p")).map(node => ({
    tag: node.tagName, text: node.textContent?.slice(0, 80), rect: node.getBoundingClientRect().toJSON(),
  })));
  await page.goto("/repos/alice/demo");
  await paintedFonts();
  const cold = await readShift();
  await info.attach("cold-font-layout-shift", { body: JSON.stringify(cold, null, 2), contentType: "application/json" });
  if (cold.supported) expect(cold.value).toBeLessThanOrEqual(0.1);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let withheld = 0;
  await page.route("**/*.woff2", async route => { withheld++; await gate; await route.continue(); });
  let before;
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect.poll(() => withheld).toBeGreaterThan(0);
    await expect.poll(() => page.evaluate(() => document.fonts.status)).toBe("loading");
    expect(await page.evaluate(() => Array.from(document.fonts).filter(font => font.family.includes("OpenGit Fusion") && font.status === "loaded").length)).toBe(0);
    before = await rectangles();
    const fallback = info.outputPath("delayed-swap-fallback.png");
    await page.screenshot({ path: fallback, animations: "disabled" });
    await info.attach("delayed-swap-fallback", { path: fallback, contentType: "image/png" });
  } finally { release(); }
  await paintedFonts();
  expect(await page.evaluate(() => Array.from(document.fonts).filter(font => font.family.includes("OpenGit Fusion") && font.status === "loaded").length)).toBeGreaterThan(0);
  const delayed = await readShift();
  const after = await rectangles();
  await info.attach("delayed-font-layout-shift", { body: JSON.stringify({ delayed, before, after }, null, 2), contentType: "application/json" });
  if (delayed.supported) expect(delayed.value).toBeLessThanOrEqual(0.1);
  for (const zoom of [1, 1.25, 1.5, 2]) {
    await page.evaluate(value => { document.documentElement.style.zoom = String(value); }, zoom);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.locator("code").first()).toBeVisible();
    const source = page.locator('[role="region"]').filter({ has: page.locator("pre") }).first();
    await source.focus();
    await page.keyboard.press("ArrowRight");
    await evidence(page, info, `layout-scale-${zoom}`);
  }
  await info.attach("font-network-and-layout-shift", { body: JSON.stringify({ cold, delayed, resources, totalBytes: resources.reduce((sum, item) => sum + item.bytes, 0) }, null, 2), contentType: "application/json" });
});
