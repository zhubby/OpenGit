/**
 * [INPUT]: 结构化事件动作、通知与导入结果、编号和服务器时间或演示相对时间。
 * [OUTPUT]: 当前语言的活动描述（含评论删除、撤回评审、标签、里程碑和权限变更）、演示相对时间和 UTC 时间，用户数据与机器字段保持原文。
 * [POS]: 页面、通知和历史记录共用的展示适配器，不改 SSE 或 BFF 协议。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useFormatter, useTranslations } from "next-intl";
import type { NotificationRecord } from "@/lib/notifications";

export function DisplayTime({ value }: { value: string }) {
  const t = useTranslations("home");
  const format = useFormatter();
  const relative = /^(\d+) (min|hr|days?|weeks?) ago$/.exec(value);
  if (relative) return <>{t(`time_${relative[2].replace(/s$/, "")}`, { count: Number(relative[1]) })}</>;
  if (["now", "yesterday", "recently", "pending invite"].includes(value)) return <>{t(`time_${value.replaceAll(" ", "_")}`)}</>;
  const date = /^\d{1,12}$/.test(value) ? new Date(Number(value) * 1000) : /^\d{4}-\d{2}-\d{2}/.test(value) ? new Date(value) : null;
  if (date && Number.isFinite(date.getTime())) return <time dateTime={date.toISOString()}>{format.dateTime(date, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC</time>;
  return <>{value}</>;
}

function parseDisplayDate(value: string): Date | null {
  const date = /^\d{1,12}$/.test(value)
    ? new Date(Number(value) * 1000)
    : /^\d{4}-\d{2}-\d{2}/.test(value)
      ? new Date(value)
      : null;
  return date && Number.isFinite(date.getTime()) ? date : null;
}

/** 代码目录、Wiki 和讨论使用短的相对时间，完整时间保留在 title 中供核对。 */
export function RelativeTime({ value }: { value: string }) {
  const t = useTranslations("home");
  const format = useFormatter();
  const date = parseDisplayDate(value);
  if (!date) return <DisplayTime value={value} />;
  const elapsed = Math.max(0, Date.now() - date.getTime());
  const seconds = Math.floor(elapsed / 1000);
  const message = seconds < 5
    ? t("time_now")
    : seconds < 60
      ? t("time_sec", { count: seconds })
      : seconds < 3600
        ? t("time_min", { count: Math.floor(seconds / 60) })
        : seconds < 86400
          ? t("time_hr", { count: Math.floor(seconds / 3600) })
          : seconds < 604800
            ? t("time_day", { count: Math.floor(seconds / 86400) })
            : seconds < 2419200
              ? t("time_week", { count: Math.floor(seconds / 604800) })
              : format.dateTime(date, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC";
  return <time dateTime={date.toISOString()} title={date.toISOString()} suppressHydrationWarning>{message}</time>;
}

const knownActions: Record<string, string> = {
  "issue.created": "issue_created", "issue.updated": "issue_updated", "issue.closed": "issue_closed", "issue.reopened": "issue_reopened", "issue.assigned": "issue_assigned",
  "mr.created": "mr_created", "mr.updated": "mr_updated", "mr.merged": "mr_merged", "mr.closed": "mr_closed", "mr.refreshed": "mr_refreshed", "mr.preview": "mr_preview",
  "item.updated": "item_updated", "issue.linked": "issue_linked", "issue.unlinked": "issue_unlinked",
  "comment": "comment", "push": "push", "push.options": "push_options", "review": "review", "check": "check",
  "comment.deleted": "comment_deleted", "review.withdrawn": "review_withdrawn",
  "label": "label", "milestone": "milestone", "path_rule.changed": "path_rule_changed",
  "ssh_key.added": "ssh_key_added", "ssh_key.deleted": "ssh_key_deleted", "lfs.upload": "lfs_upload",
  "token.rotated": "token_rotated", "site.member_changed": "site_member_changed",
  "repository.created": "repository_created", "repository.updated": "repository_updated", "repository.archived": "repository_archived", "repository.deleted": "repository_deleted",
  "repository.transfer": "repository_transfer", "repository.restored": "repository_restored", "repository.purged": "repository_purged",
  "access.changed": "access_changed", "rules.changed": "rules_changed", "ref_rule.changed": "ref_rule_changed",
  "release": "release", "release.removed": "release_removed", "fork.created": "fork_created", "template.created": "template_created",
  "merge.queued": "merge_queued", "merge.cancelled": "merge_cancelled", "merge.retry_requested": "merge_retry_requested",
  "discussion.created": "discussion_created", "discussion.updated": "discussion_updated", "discussion.closed": "discussion_closed", "discussion.reopened": "discussion_reopened",
  "discussion.answered": "discussion_answered", "discussion.unanswered": "discussion_unanswered", "discussion.deleted": "discussion_deleted",
  "discussion.reply.created": "discussion_reply_created", "discussion.reply.updated": "discussion_reply_updated", "discussion.reply.deleted": "discussion_reply_deleted",
  "discussion.category.created": "discussion_category_created", "discussion.category.deleted": "discussion_category_deleted",
  "wiki.created": "wiki_created", "wiki.updated": "wiki_updated", "wiki.deleted": "wiki_deleted", "wiki.restored": "wiki_restored",
  "created": "issue_created", "updated": "issue_updated", "closed": "issue_closed", "reopened": "issue_reopened",
};

type Action = { action: string; number?: string; branch?: string; count?: number };

/** 返回字符串，让可见活动与通知无障碍名称共享同一翻译。 */
export function useEventText() {
  const t = useTranslations("home");
  return ({ action, number, branch, count }: Action): string => {
    if (action === "fixture.issue.opened") return t("event_fixture_opened", { number: number ?? "" });
    if (action === "fixture.issue.commented") return t("event_fixture_commented", { number: number ?? "" });
    if (action === "fixture.commits.pushed") return t("event_fixture_push", { count: count ?? 0, branch: branch ?? "" });
    if (action === "fixture.branch.created") return t("event_fixture_branch", { branch: branch ?? "" });
    const key = Object.hasOwn(knownActions, action) ? knownActions[action] : undefined;
    return (key ? t(`event_${key}`) : t("event_unknown", { action })) + (number && number !== "0" ? ` #${number}` : "");
  };
}

export function EventAction(props: Action) {
  const text = useEventText();
  return <>{text(props)}</>;
}

/** 顶栏、收件箱及已读按钮共用通知文案。 */
export function useNoticeText() {
  const t = useTranslations("notifications");
  const eventText = useEventText();
  return (item: NotificationRecord) => {
    if (item.importState) return t(`import_${item.importState}`, { repository: item.text });
    const event = item.event ?? item.activity;
    if (event) return `${event.actor} ${eventText(event)}`;
    if (item.text === "You were added as a reviewer on a change") return t("added_reviewer");
    return item.text;
  };
}
