/**
 * [INPUT]: 注册模式、邮箱验证标志、int64 版本号和只读演示页。
 * [OUTPUT]: 校验策略投影和输入限制，并确认演示页不会读取真实策略或提交更改。
 * [POS]: Admin 注册配置的字段与演示回归，真实管理员操作由集成测试覆盖。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { parseRegistrationPolicy, projectRegistrationPolicy } from "../lib/admin/registration";

const policy = { mode: "open", requireEmailVerify: false, version: "1" };

test("registration policy accepts four modes and only exposes policy fields", () => {
  for (const mode of ["open", "closed", "invite_only", "verified_email"]) {
    for (const requireEmailVerify of [true, false]) {
      const expected = { ...policy, mode, requireEmailVerify };
      expect(projectRegistrationPolicy({ ...expected, updatedBy: "private" })).toEqual(expected);
    }
  }
  for (const mode of [undefined, null, 1, "", " open", "OPEN", "invite", "unknown"]) {
    expect(parseRegistrationPolicy({ ...policy, mode })).toBeNull();
  }
  for (const requireEmailVerify of [undefined, null, 0, 1, "", "true", [], {}]) {
    expect(parseRegistrationPolicy({ ...policy, requireEmailVerify })).toBeNull();
  }
  expect(() => projectRegistrationPolicy({})).toThrow();
});

test("registration policy preserves positive int64 versions and rejects unchecked updates", () => {
  const max = { ...policy, version: "9223372036854775807" };
  expect(projectRegistrationPolicy(max)).toEqual(max);
  for (const version of [undefined, null, 1, "", "0", "01", "-1", " 1", "+1", "1.0", "1e2", "9223372036854775808"]) {
    expect(parseRegistrationPolicy({ ...policy, version })).toBeNull();
  }
});

test("registration policy preview shows read-only defaults without requests", async ({ page }) => {
  test.skip(!!process.env.OPENGIT_TEST_URL, "Requires fixture mode.");
  const calls: string[] = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname === "/api/admin/settings/registration") calls.push(request.method());
  });
  await page.goto("/admin/settings?section=registration");
  const form = page.locator("#registration-settings");
  const mode = form.getByRole("combobox");
  await expect(mode).toHaveValue("open");
  await expect(mode).toBeDisabled();
  await expect(mode.locator("option")).toHaveCount(4);
  await expect(form.getByRole("checkbox")).not.toBeChecked();
  await expect(form.getByRole("checkbox")).toBeDisabled();
  await expect(form.getByRole("button", { name: "Save registration policy" })).toBeDisabled();
  expect(calls).toEqual([]);
});
