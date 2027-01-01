/**
 * [INPUT]: 个人或组织详情页确认可见的所有者名称与当前语言。
 * [OUTPUT]: 带所有者筛选的项目目录链接。
 * [POS]: 个人资料和组织概览共用的项目入口，项目读取权限由服务端验证。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { FolderKanban } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { projectsHref } from "@/lib/projects/model";
import { Button } from "@/components/ui/button";

export function OwnerProjectsLink({ owner }: { owner: string }) {
  const t = useTranslations("directory");
  return <Button variant="outline" size="sm" asChild>
    <Link href={projectsHref(owner)}><FolderKanban aria-hidden />{t("projects_heading")}</Link>
  </Button>;
}
