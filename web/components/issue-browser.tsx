/**
 * [INPUT]: 按仓库和类型筛选后的 Issue 数据、仓库标签与授权入口。
 * [OUTPUT]: 当前语言的状态筛选、已知的评论数、标签管理弹窗、空列表与指向 Issue 详情的短链接。
 * [POS]: Issue 列表交互边界，演示模式禁用写操作，真实模式链接建单页面。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { repositoryPath } from "@/lib/resource-routes";
import { useTranslations } from "next-intl";
import { DisplayTime } from "@/components/localized-data";
import Link from "next/link";
import { useState } from "react";
import { CircleCheck, CircleDot, MessageSquare, Plus } from "lucide-react";
import type { Issue } from "@/lib/fixtures";
import { Button } from "./ui/button";

import { LabelManager } from "./issues/label-manager";
import { IssueLabels } from "./issues/issue-labels";
import type { IssueLabel } from "@/lib/issues/labels";

const filters = ["Open", "Closed", "All"] as const;

export function IssueBrowser({ issues, newIssueHref, archived, manager, labels = [] }: {
  issues: Issue[]; newIssueHref?: string; archived?: boolean;
  manager?: { owner: string; repo: string }; labels?: IssueLabel[];
}) {
  const t = useTranslations("issues");
  const [filter, setFilter] = useState<(typeof filters)[number]>("Open");
  const visible = issues.filter(item => filter === "All" || item.state === filter.toUpperCase());
  const open = issues.filter(item => item.state === "OPEN").length;
  const counts = { Open: open, Closed: issues.length - open, All: issues.length };

  return (
    <section className="panel" aria-label={t("repository_issues")}>
      <div className="panel-heading">
        <div className="flex flex-wrap gap-1" role="group" aria-label={t("filter_issues_by_state")}>
          {filters.map(item => (
            <Button key={item} size="sm" variant={filter === item ? "default" : "ghost"}
              aria-pressed={filter === item} onClick={() => setFilter(item)}>
              {t(item)} {counts[item]}
            </Button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {manager && <LabelManager {...manager} labels={labels} />}
          {!archived && <Button className={newIssueHref ? "" : "hidden sm:flex"} size="sm" variant="outline" disabled={!newIssueHref} asChild={Boolean(newIssueHref)} title={newIssueHref ? undefined : t("unavailable_in_the_read_only_demo")}>
          {newIssueHref ? <Link href={newIssueHref}><Plus aria-hidden />{t("new_issue")}</Link> : <><Plus aria-hidden />{t("new_issue")}</>}
          </Button>}
        </div>
      </div>
      <p role="status" className={visible.length ? "sr-only" : "p-6 text-sm text-muted-foreground"}>
        {visible.length ? t("results", {count: visible.length}) : t("no_matching_issues")}
      </p>
      {visible.map(issue => {
        const StateIcon = issue.state === "OPEN" ? CircleDot : CircleCheck;
        return (
          <Link key={issue.number} href={repositoryPath(issue.repo) + "/issues/" + issue.number}
            className="group flex items-start gap-3 border-b border-border px-4 py-5 last:border-b-0 hover:bg-muted sm:px-5">
            <StateIcon size={17} aria-label={t(issue.state)} className={issue.state === "OPEN" ? "mt-0.5 text-primary" : "mt-0.5 text-muted-foreground"} />
            <span className="min-w-0 flex-1">
              <span className="block text-sm leading-5 font-semibold group-hover:text-primary">
                <span className="mr-2 font-normal text-muted-foreground">#{issue.number}</span>{issue.title}
              </span>
              <span className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span>{issue.author} · <DisplayTime value={issue.updated} /></span>
                <IssueLabels names={issue.labels} labels={labels} />
              </span>
            </span>
            {issue.comments !== null && <span className="flex items-center gap-1 pt-1 text-xs text-muted-foreground">
              <MessageSquare size={14} aria-hidden />{issue.comments}<span className="sr-only"> {t("comments")}</span>
            </span>}
          </Link>
        );
      })}
    </section>
  );
}
