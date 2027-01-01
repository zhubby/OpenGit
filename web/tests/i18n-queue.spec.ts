/**
 * [INPUT]: 中英文评审词典、合并队列支持的方式、失败类型和未知枚举。
 * [OUTPUT]: 验证队列展示翻译后的合并方式、退避原因与状态，不直接暴露机器枚举。
 * [POS]: Playwright 离线渲染回归，不发起队列读写。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { NextIntlClientProvider } from "next-intl";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MergeQueuePanel } from "../components/reviews/merge-queue-panel";
import en from "../messages/en/reviews.json";
import zh from "../messages/zh-CN/reviews.json";

const cases = [
  ["squash", "linear_merge_impossible"],
  ["rebase", "precondition"],
  ["ff", "capacity"],
  ["merge", "unavailable"],
  ["merge", "merge_failed"],
  ["future_method", "future_reason"],
] as const;

for (const [locale, reviews] of [["en", en], ["zh-CN", zh]] as const) {
  test(`localizes merge methods, queue failures and unknown values in ${locale}`, () => {
    for (const [method, reason] of cases) {
      const entry = {
        method, reason, number: "17", created: "1700000000", retryAt: "1700000120", state: "retry_due",
        head: "f".repeat(40), failures: "2",
      };
      const initial = { data: { entries: [entry] }, meta: { next: null, canManage: false } };
      const props = {
        locale, messages: { reviews }, timeZone: "UTC",
        children: createElement(MergeQueuePanel, { repo: "alice/demo", initial }),
      };
      const html = renderToStaticMarkup(createElement(NextIntlClientProvider, props));
      expect(html).toContain(method === "future_method" ? reviews.method_other : reviews[`method_${method}`]);
      expect(html).toContain(reason === "future_reason" ? reviews.queue_reason_merge_failed : reviews[`queue_reason_${reason}`]);
      expect(html).toContain(reviews.queue_retry_due);
      expect(html).not.toContain("future_");
    }
  });
}
