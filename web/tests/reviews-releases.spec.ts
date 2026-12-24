/**
 * [INPUT]: 本地 OpenGit Web 原型和桌面、手机视口。
 * [OUTPUT]: P1 MR/Release 只读页面路径、筛选、版本切换与安全标签键回归断言。
 * [POS]: 静态原型验收，不覆盖真实评审、发布或二进制下载。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { expect, test } from "@playwright/test";

const repo = "/repos/alice/demo";

test("merge request list keeps MR data separate from issues", async ({ page }) => {
  await page.goto(`${repo}/pulls`);
  const panel = page.getByRole("region", { name: "Merge requests" });
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Merge Requests");
  await expect(panel.getByRole("link")).toHaveCount(1);
  await expect(panel.getByRole("link").first()).toContainText("!43");
  await expect(panel).toContainText("fix/stream-retry");
  await panel.getByRole("button", { name: "Merged 0" }).click();
  await expect(panel.getByRole("link")).toHaveCount(0);
  await expect(panel).toContainText("No matching merge requests.");
  await panel.getByRole("button", { name: "Open 1" }).click();
  await panel.getByRole("link").click();
  await expect(page).toHaveURL(`${repo}/pulls/43`);
});

test("merge request versions switch diff and reviews without enabling writes", async ({ page }) => {
  await page.goto(`${repo}/pulls/43`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Fix event replay");
  const diff = page.getByRole("region", { name: "Diff for version 3" });
  await expect(diff).toContainText("confirmed_id");
  await page.getByLabel("Select merge request version").selectOption("1");
  await expect(page.getByRole("region", { name: "Diff for version 1" })).toContainText("save_cursor");
  await expect(page.getByRole("button", { name: "Merge request" })).toBeDisabled();
  await expect(page.getByRole("region", { name: "Review history" })).toContainText("CHANGES_REQUESTED");
});

test("release list filters stable versions and uses encoded tag routes", async ({ page }) => {
  await page.goto(`${repo}/releases`);
  await expect(page.getByRole("button", { name: "Create release" })).toHaveCount(0);
  const panel = page.getByRole("region", { name: "Releases" });
  await expect(panel.getByRole("link")).toHaveCount(2);
  await panel.getByRole("button", { name: "Stable 2" }).click();
  await expect(panel.getByRole("link")).toHaveCount(2);
  const stableRelay = panel.getByRole("link").filter({ hasText: "v1.6.1" });
  await expect(stableRelay).toHaveCount(1);
  await stableRelay.click();
  await expect(page).toHaveURL(`${repo}/releases/djEuNi4x`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Stable relay");
  await expect(page.getByRole("region", { name: "Release assets" })).toContainText("SHA256SUMS");
  await expect(page.getByRole("button", { name: /Download/ }).first()).toBeDisabled();
});

test("unknown merge request and release keys return 404", async ({ request }) => {
  for (const path of [`${repo}/pulls/99`, `${repo}/pulls/043`, `${repo}/releases/not-a-tag`, `/repos/infra/opengit-docs/releases/djEuNi4x`]) {
    expect((await request.get(path)).status(), path).toBe(404);
  }
});
