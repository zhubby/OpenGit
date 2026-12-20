/**
 * [INPUT]: 构建完成的 Web、字体测试和可选现有测试 URL。
 * [OUTPUT]: 独立多引擎、DPR2 与 Chromium 原生页面缩放字体验收。
 * [POS]: 字体专项入口，复用项目的 production 启动方式。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { defineConfig } from "@playwright/test";

const baseURL = process.env.OPENGIT_TEST_URL ?? "http://127.0.0.1:3111";
// Delayed-font evidence captures painted fallback before download finishes.
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = "1";

export default defineConfig({
  testDir: "./tests",
  testMatch: /fonts(?:-native-zoom)?\.spec\.ts/,
  fullyParallel: false,
  workers: 2,
  reporter: "list",
  use: { baseURL, locale: "en", reducedMotion: "reduce", viewport: { width: 1440, height: 900 } },
  projects: [
    { name: "font-chromium", testMatch: "fonts.spec.ts", use: { browserName: "chromium" } },
    { name: "font-firefox", testMatch: "fonts.spec.ts", use: { browserName: "firefox" } },
    { name: "font-webkit", testMatch: "fonts.spec.ts", use: { browserName: "webkit" } },
    { name: "font-mobile-dpr2", testMatch: "fonts.spec.ts", use: { browserName: "chromium", viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true } },
    { name: "font-compact", testMatch: "fonts.spec.ts", use: { browserName: "chromium", viewport: { width: 320, height: 640 } } },
    { name: "font-native-zoom", testMatch: "fonts-native-zoom.spec.ts", use: { browserName: "chromium" } },
  ],
  webServer: process.env.OPENGIT_TEST_URL ? undefined : {
    command: "WEB_ORIGIN=http://127.0.0.1:3111 npm run start -- --hostname 127.0.0.1 --port 3111",
    url: baseURL,
    reuseExistingServer: false,
  },
});
