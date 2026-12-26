/**
 * [INPUT]: 已按权限筛选、带资源地址的近期活动。
 * [OUTPUT]: 用不同图标、动作、标题、引用和时间区分的活动时间线。
 * [POS]: 个人主页的跨仓活动区，复用通知的双语动作与时间格式。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Link from "next/link";
import { useTranslations } from "next-intl";
import { BookOpen, CircleDot, GitBranch, GitPullRequest, MessageSquare, Tag } from "lucide-react";
import { DisplayTime, EventAction } from "@/components/localized-data";
import { PixelIcon } from "@/components/pixel-icons";
import type { ActivityItem } from "@/lib/home-activity";

const icons = {
  issue: CircleDot, mr: GitPullRequest, push: GitBranch, comment: MessageSquare, release: Tag, repository: BookOpen,
};

export function HomeActivity({ items }: { items: ActivityItem[] }) {
  const t = useTranslations("home");
  return <section className="panel" aria-label={t("recent_activity")}>
    <div className="panel-heading">
      <h2 className="section-label"><PixelIcon name="feed" />{t("recent_activity")}</h2>
    </div>
    <ol>
      {items.map(item => {
        const Icon = icons[item.kind];
        const color = item.kind === "comment" || item.kind === "release" ? "text-[var(--amber)]"
          : item.kind === "push" || item.kind === "mr" ? "text-[var(--blue)]" : "text-primary";
        return <li key={item.id} data-event-id={item.id} className="group relative">
          <Link href={item.href} prefetch={false} className="flex items-start gap-3 px-4 py-3.5 hover:bg-muted sm:px-5">
            <span aria-hidden className={`relative z-10 mt-0.5 shrink-0 bg-[var(--panel)] py-0.5 group-hover:bg-muted ${color}`}>
              <Icon size={16} />
            </span>
            <span className="min-w-0 flex-1 text-[13px] leading-5">
              <span className="block text-muted-foreground">
                <strong className="text-foreground">{item.actor}</strong>{" "}
                {item.verdict ? t(`activity_review_${item.verdict}`) : item.change && item.refType ? t(`activity_ref_${item.change}`, { type: item.refType })
                  : <EventAction action={item.action} number={item.reference ? undefined : item.number} />}
                {item.reference && <> <bdi className={`font-mono text-xs ${color}`}>{item.reference}</bdi></>}
              </span>
              {(item.oid || item.title) && <span className="mt-0.5 block font-medium group-hover:text-primary">
                {item.oid && <code className="mr-2 text-xs text-[var(--blue)]">{item.oid.slice(0, 7)}</code>}
                {item.title}
              </span>}
              {item.excerpt && <span className={`mt-1 line-clamp-2 text-xs leading-5 text-muted-foreground ${item.kind === "comment" ? "border-l-2 border-border pl-2" : ""}`}>{item.excerpt}</span>}
              <span className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                <span className="text-primary">{item.repo}</span>
                <span><DisplayTime value={item.created} /></span>
              </span>
            </span>
          </Link>
          <span aria-hidden className="absolute top-8 bottom-[-18px] left-6 border-l border-border group-last:hidden sm:left-7" />
        </li>;
      })}
    </ol>
    {!items.length && <p role="status" className="p-5 text-sm text-muted-foreground">{t("no_recent_activity")}</p>}
  </section>;
}
