/**
 * [INPUT]: Wiki 或仓库 README 的 Markdown 容器及预期界面语言。
 * [OUTPUT]: 验证脚注标题、重复引用的返回名称和双向锚点。
 * [POS]: 真实浏览器共用的 Markdown 无障碍验收。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, type Locator } from "@playwright/test";

export async function checkFootnotes(container: Locator, locale: "en" | "zh-CN") {
  const en = locale === "en";
  const heading = container.getByRole("heading", { name: en ? "Footnotes" : "脚注", exact: true });
  await expect(heading).toHaveCount(1);
  const label = await heading.getAttribute("id");
  expect(label).toBeTruthy();
  const references = container.locator("sup > a[aria-describedby]");
  await expect(references).toHaveCount(2);
  for (const [index, number] of ["1", "1-2"].entries()) {
    const reference = references.nth(index);
    const back = container.getByRole("link", { name: (en ? "Back to reference " : "返回脚注引用 ") + number, exact: true });
    await expect(reference).toHaveAttribute("aria-describedby", label!);
    await expect(back).toBeVisible();
    const anchor = await reference.getAttribute("id");
    expect(anchor).toBeTruthy();
    await expect(back).toHaveAttribute("href", "#" + anchor);
    const note = await back.locator("xpath=ancestor::li[1]").getAttribute("id");
    expect(note).toBeTruthy();
    await expect(reference).toHaveAttribute("href", "#" + note);
  }
}
