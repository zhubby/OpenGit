import { defineConfig } from "@playwright/test";

const baseURL = process.env.OPENGIT_TEST_URL ?? "http://127.0.0.1:3110";

export default defineConfig({
  testDir: "./tests",
  testIgnore: ["fonts.spec.ts", "fonts-native-zoom.spec.ts"],
  reporter: "list",
  use: { baseURL, locale: "en", browserName: "chromium", reducedMotion: "reduce" },
  projects: [
    { name: "desktop", use: { viewport: { width: 1440, height: 900 } } },
    { name: "mobile", use: { viewport: { width: 390, height: 844 }, hasTouch: true } },
    { name: "compact", use: { viewport: { width: 320, height: 640 }, hasTouch: true } },
  ],
  webServer: process.env.OPENGIT_TEST_URL ? undefined : {
    command: "WEB_ORIGIN=http://127.0.0.1:3110 npm run start -- --hostname 127.0.0.1 --port 3110",
    url: baseURL,
  },
});
