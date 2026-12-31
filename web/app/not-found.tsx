/**
 * [INPUT]: 未匹配的路径或资源。
 * [OUTPUT]: 提供返回个人主页和仓库目录链接的缺失页。
 * [POS]: App Router 的 404 界面。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Button } from "@/components/ui/button";

export default async function NotFound() {
  const t = await getTranslations("common");
  return <div className="mx-auto max-w-lg px-5 py-24 text-center">
    <p className="font-pixel text-7xl text-primary">404</p>
    <h1 className="my-5 text-xl">{t("resourceUnavailable")}</h1>
    <div className="flex flex-wrap justify-center gap-3">
      <Button asChild><Link href="/">{t("back")}</Link></Button>
      <Button variant="outline" asChild><Link href="/explore">{t("repositories")}</Link></Button>
    </div>
  </div>;
}
