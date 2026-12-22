/**
 * [INPUT]: 当前测试页面。
 * [OUTPUT]: 仅在当前文档拦截复制操作，返回最后写入的文本，不读写系统剪贴板。
 * [POS]: 代码页交互与真实 Git 克隆验收共用的浏览器测试辅助。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import type { Page } from "@playwright/test";

export async function captureClipboard(page: Page) {
  await page.evaluate(() => {
    let text = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (value: string) => { text = value; }, captured: () => text },
    });
  });
  return () => page.evaluate(() => (navigator.clipboard as Clipboard & { captured(): string }).captured());
}
