/**
 * [INPUT]: 仓库事件动作、导入结果、双语主页与通知词典以及共用展示组件。
 * [OUTPUT]: 验证已知动作及五种导入结果使用本地化文案，编号不变，未知动作保留协议字面值。
 * [POS]: Playwright 离线组件回归，不访问服务或写入仓库数据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { NextIntlClientProvider } from "next-intl";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EventAction, useNoticeText } from "../components/localized-data";
import { notificationFromImport } from "../lib/notifications";
import { terminalStates } from "../lib/imports/stages";
import enNotices from "../messages/en/notifications.json";
import zhNotices from "../messages/zh-CN/notifications.json";
import en from "../messages/en/home.json";
import zh from "../messages/zh-CN/home.json";

const events = [
  ["comment.deleted", "event_comment_deleted"],
  ["review.withdrawn", "event_review_withdrawn"],
  ["label", "event_label"],
  ["milestone", "event_milestone"],
  ["path_rule.changed", "event_path_rule_changed"],
  ["ssh_key.added", "event_ssh_key_added"],
  ["ssh_key.deleted", "event_ssh_key_deleted"],
  ["lfs.upload", "event_lfs_upload"],
  ["token.rotated", "event_token_rotated"],
  ["site.member_changed", "event_site_member_changed"],
  ["issue.assigned", "event_issue_assigned"],
  ["issue.linked", "event_issue_linked"],
  ["issue.unlinked", "event_issue_unlinked"],
] as const;

for (const [locale, home] of [["en", en], ["zh-CN", zh]] as const) {
  test(`translates every private import result in ${locale}`, () => {
    const notifications = locale === "en" ? enNotices : zhNotices;
    function Notice({ state }: { state: typeof terminalStates[number] }) {
      const text = useNoticeText();
      return text(notificationFromImport({ id: "import:1", job: "a".repeat(32), owner: "alice", name: "demo", state, updated: 1, read: false }));
    }
    for (const state of terminalStates) {
      const props = { locale, messages: { home, notifications }, timeZone: "UTC", children: createElement(Notice, { state }) };
      expect(renderToStaticMarkup(createElement(NextIntlClientProvider, props)))
        .toBe(notifications[`import_${state}`].replace("{repository}", "alice/demo"));
    }
  });

  test(`translates repository activity and notification actions in ${locale}`, () => {
    function render(action: string, number = "0") {
      const props = {
        locale, messages: { home }, timeZone: "UTC",
        children: createElement(EventAction, { action, number }),
      };
      return renderToStaticMarkup(createElement(NextIntlClientProvider, props));
    }

    for (const [action, key] of events) {
      expect(render(action), action).toEqual(home[key]);
      if (locale === "zh-CN" && action.startsWith("issue.")) expect(render(action)).toContain("议题");
    }
    expect(render("comment.deleted", "42")).toEqual(home.event_comment_deleted + " #42");
    expect(render("future.action")).toEqual(home.event_unknown.replace("{action}", "future.action"));
  });
}
