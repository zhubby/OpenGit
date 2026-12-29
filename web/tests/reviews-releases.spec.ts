/**
 * [INPUT]: 本地 OpenGit Web 原型和桌面、手机视口。
 * [OUTPUT]: MR/Release 只读页面路径、主题下拉筛选、版本切换与可读标签短路由回归断言。
 * [POS]: 静态原型验收，不覆盖真实评审、发布或二进制下载。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { expect, test } from "@playwright/test";

const repo = "/alice/demo";

test("merge request list keeps MR data separate from issues", async ({ page }) => {
  await page.goto(`${repo}/pulls`);
  const panel = page.getByRole("region", { name: "Merge requests" });
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Merge Requests");
  await expect(panel.getByRole("link")).toHaveCount(1);
  await expect(panel.getByRole("link").first()).toContainText("!43");
  await expect(panel).toContainText("fix/stream-retry");
  const filter = panel.getByRole("combobox", { name: "Filter merge requests" });
  await expect(panel.locator("select")).toHaveCount(0);
  await filter.click();
  await panel.getByRole("option", { name: "Merged 0" }).click();
  await expect(panel.getByRole("link")).toHaveCount(0);
  await expect(panel).toContainText("No matching merge requests.");
  await filter.press("ArrowUp");
  await filter.press("ArrowUp");
  await filter.press("Enter");
  await expect(filter).toHaveText("Open 1");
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

test("release list filters stable versions and links directly to readable tags", async ({ page }) => {
  await page.goto(`${repo}/releases`);
  await expect(page.getByRole("link", { name: "Create release" })).toHaveCount(0);
  const panel = page.getByRole("region", { name: "Releases" });
  await expect(panel.getByRole("link")).toHaveCount(2);
  await panel.getByRole("button", { name: "Stable 2" }).click();
  await expect(panel.getByRole("link")).toHaveCount(2);
  const stableRelay = panel.getByRole("link").filter({ hasText: "v1.6.1" });
  await expect(stableRelay).toHaveCount(1);
  await stableRelay.click();
  await expect(page).toHaveURL(`${repo}/releases/v1.6.1`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Stable relay");
  await expect(page.getByRole("region", { name: "Release assets" })).toContainText("SHA256SUMS");
  await expect(page.getByRole("button", { name: /Download/ }).first()).toBeDisabled();
});

test("unknown merge requests and release tags return 404", async ({ request }) => {
  for (const path of [`${repo}/pulls/99`, `${repo}/pulls/043`, `${repo}/releases/not-a-tag`, `/infra/opengit-docs/releases/v1.6.1`]) {
    expect((await request.get(path)).status(), path).toBe(404);
  }
});
