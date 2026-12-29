/**
 * [INPUT]: 当前界面语言与共享通知列表。
 * [OUTPUT]: 页面标题和占满站点内容区的单栏收件箱。
 * [POS]: 通知路由，筛选、已读和自动刷新由 NotificationList 管理。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { useTranslations } from "next-intl";
import { getTranslations } from "next-intl/server";
import { NotificationList } from "@/components/notification-list";
import { SectionTitle } from "@/components/terminal";

export async function generateMetadata() {
  const t = await getTranslations("notifications");
  return { title: t("title") };
}

export default function NotificationsPage() {
  const t = useTranslations("notifications");
  return <>
    <SectionTitle kicker={t("kicker")} title={t("title")} />
    <NotificationList />
  </>;
}
