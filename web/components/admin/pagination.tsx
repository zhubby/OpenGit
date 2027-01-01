/**
 * [INPUT]: 管理列表的首、前、后页地址与可选的当前页码。
 * [OUTPUT]: 支持键盘和窄屏的双语翻页导航，边界操作不可用。
 * [POS]: 组织、仓库、项目和用户管理共用，整页加载以重新检查管理员权限。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { ChevronLeft, ChevronRight, ChevronsLeft } from "lucide-react";
import { useTranslations } from "next-intl";

export type AdminPaginationProps = {
  firstHref: string;
  previousHref: string | null;
  nextHref: string | null;
  page: number | null;
};

export function AdminPagination({ firstHref, previousHref, nextHref, page }: AdminPaginationProps) {
  const t = useTranslations("admin");
  const controls = [
    { href: page === 1 ? null : firstHref, label: t("first_page"), Icon: ChevronsLeft },
    { href: previousHref, label: t("previous_page"), Icon: ChevronLeft },
    { href: nextHref, label: t("next_page"), Icon: ChevronRight },
  ];
  return <nav aria-label={t("pagination")} className="mt-3 flex flex-wrap items-center justify-end gap-1 text-xs">
    {page !== null && <span aria-current="page" className="mr-auto text-muted-foreground">{t("page_number", { page })}</span>}
    {controls.map(({ href, label, Icon }) => {
      const content = <><Icon size={15} aria-hidden /><span className="sr-only sm:not-sr-only">{label}</span></>;
      const style = "inline-flex min-h-10 min-w-10 items-center justify-center gap-1 border border-border px-2 sm:min-h-8";
      return href
        ? <a key={label} href={href} title={label} className={`${style} hover:border-primary hover:text-primary`}>{content}</a>
        : <button key={label} type="button" disabled title={label} className={`${style} text-muted-foreground opacity-50`}>{content}</button>;
    })}
  </nav>;
}
