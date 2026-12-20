/**
 * [INPUT]: 生产 Web 和仅存在于临时 Chromium 上下文的 tabs 权限扩展。
 * [OUTPUT]: 100/125/150/200% 原生页面缩放、实际 DPR/视口和字体截图证据。
 * [POS]: 独立字体配置专用，不修改用户浏览器配置或使用 CSS zoom 代替原生缩放。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect, test } from "@playwright/test";

type ZoomTabs = {
  query(options: { url: string }): Promise<Array<{ id: number }>>;
  setZoom(id: number, factor: number): Promise<void>;
  getZoom(id: number): Promise<number>;
};

test("native browser zoom preserves readable UI and source at 100/125/150/200 percent", async ({ baseURL }, info) => {
  const extension = await mkdtemp(join(tmpdir(), "opengit-font-zoom-"));
  await writeFile(join(extension, "manifest.json"), JSON.stringify({
    manifest_version: 3,
    name: "OpenGit font zoom acceptance",
    version: "1.0",
    permissions: ["tabs"],
    background: { service_worker: "background.js" },
  }));
  await writeFile(join(extension, "background.js"), "chrome.runtime.onInstalled.addListener(() => {});");
  const context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    headless: true,
    baseURL,
    locale: "en",
    reducedMotion: "reduce",
    viewport: { width: 1440, height: 900 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
    const page = await context.newPage();
    await page.goto("/repos/alice/demo");
    await page.evaluate(async () => {
      await Promise.all([
        document.fonts.load('14px "OpenGit Fusion UI"', "OpenGit 中文 한글"),
        document.fonts.load('12px "OpenGit Fusion Mono"', "OpenGit 中文ＡＢ"),
      ]);
      await document.fonts.ready;
    });
    const measurements = [];
    const initial = await page.evaluate(() => ({ dpr: devicePixelRatio, width: innerWidth }));
    for (const factor of [1, 1.25, 1.5, 2]) {
      const zoom = await worker.evaluate(async ({ factor, url }) => {
        const tabs = (globalThis as unknown as { chrome: { tabs: ZoomTabs } }).chrome.tabs;
        const [tab] = await tabs.query({ url });
        await tabs.setZoom(tab.id, factor);
        return tabs.getZoom(tab.id);
      }, { factor, url: `${new URL(baseURL!).origin}/*` });
      expect(zoom).toBe(factor);
      await expect.poll(() => page.evaluate(() => devicePixelRatio)).toBeCloseTo(initial.dpr * factor, 3);
      const state = await page.evaluate(() => ({
        dpr: devicePixelRatio,
        width: innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        cssZoom: getComputedStyle(document.documentElement).zoom,
      }));
      expect(Math.abs(state.width - initial.width / factor)).toBeLessThanOrEqual(1);
      expect(state.documentWidth).toBeLessThanOrEqual(state.width);
      expect(["1", "normal"]).toContain(state.cssZoom);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.locator("code").first()).toBeVisible();
      await page.evaluate(() => window.scrollTo(0, 0));
      // Chromium fullPage capture crops the bitmap under native tab zoom.
      // Viewport screenshots retain the real browser surface dimensions.
      const screenshot = info.outputPath(`native-zoom-${factor}.png`);
      const image = await page.screenshot({ path: screenshot, animations: "disabled" });
      expect(image.readUInt32BE(16)).toBe(1440);
      expect(image.readUInt32BE(20)).toBe(900);
      await info.attach(`native-zoom-${factor}`, { path: screenshot, contentType: "image/png" });
      const source = page.locator('[role="region"]').filter({ has: page.locator("pre") }).first();
      await source.scrollIntoViewIfNeeded();
      await source.focus();
      await page.keyboard.press("ArrowRight");
      await page.locator("code").first().evaluate(node => node.scrollIntoView({ block: "center" }));
      await expect(page.locator("code").first()).toBeInViewport({ ratio: 0.9 });
      measurements.push({ factor, zoom, ...state });
    }
    await info.attach("native-zoom-measurements", { body: JSON.stringify(measurements, null, 2), contentType: "application/json" });
  } finally {
    await context.close();
    await rm(extension, { recursive: true, force: true });
  }
});
