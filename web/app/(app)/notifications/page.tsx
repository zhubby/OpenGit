/**
 * [INPUT]: 当前数据源与已认证工作区的通知状态。
 * [OUTPUT]: 当前语言的可分页筛选、持久化单条已读、按可见性轮询的收件箱。
 * [POS]: 通知路由，不建立 SSE 连接。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { useTranslations } from "next-intl";
import { getTranslations } from "next-intl/server";
import { NotificationList } from "@/components/notification-list";
import { SectionTitle, StatusLine } from "@/components/terminal";
import { webDataMode } from "@/lib/opengit/data-source";

export async function generateMetadata() {
  const t = await getTranslations("notifications");
  return { title: t("title") };
}

export default function NotificationsPage() {
  const t = useTranslations("notifications");
  const remote = webDataMode() === "remote";
  return <>
    <SectionTitle kicker={t("kicker")} title={t("title")} />
    <div className="grid items-start gap-6 lg:grid-cols-[1fr_300px]">
      <NotificationList />
      <aside className="panel p-5">
        <StatusLine tone="amber">{t("poll")} · {remote ? "OpenGit" : t("demo")}</StatusLine>
        <p className="mt-3 text-[13px] leading-6 text-muted-foreground">
          {t("instructions")}
          {remote ? t("live_instructions") : t("demo_instructions")}
        </p>
      </aside>
    </div>
  </>;
}
