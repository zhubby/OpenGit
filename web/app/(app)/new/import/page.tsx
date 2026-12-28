/**
 * [INPUT]: 远端 Web 账号、导入服务状态和用户本人任务。
 * [OUTPUT]: 仓库导入表单与可恢复的任务列表。
 * [POS]: /new/import 仓库迁入页，未登录和演示模式不可用。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { notFound, redirect } from "next/navigation";
import { currentSession } from "@/lib/auth/session";
import { authorize } from "@/lib/imports/access";
import { dashboard } from "@/lib/imports/api";
import { ImportPanel } from "@/components/imports/import-panel";

export const dynamic = "force-dynamic";
export async function generateMetadata() { return { title: (await getTranslations("imports"))("title") }; }
export default async function ImportRepositoryPage() {
  if (process.env.OPENGIT_WEB_DATA_SOURCE !== "remote") notFound();
  const session = await currentSession();
  if (!session) redirect("/login");
  const t = await getTranslations("imports");
  let initial;
  try { initial = await dashboard(await authorize(session)); }
  catch { /* 无效会话和上游异常均不回退样例。 */ }
  return <section className="grid w-full min-w-0 items-start gap-8 lg:grid-cols-[minmax(15rem,.78fr)_minmax(0,1.22fr)] lg:gap-12">
    <div className="min-w-0 lg:pt-5">
      <div className="section-label text-primary">{t("title")}</div>
      <h1 className="mt-3 font-pixel text-4xl font-semibold leading-tight sm:text-5xl">{t("title")}</h1>
      <p className="mt-4 max-w-md text-sm leading-7 text-muted-foreground">{t("intro")}</p>
      <section className="mt-8 border-y border-border py-5">
        <p className="text-xs leading-6 text-muted-foreground">{t("credential_select_help")}</p>
      </section>
    </div>
    <div className="min-w-0">{initial ? <ImportPanel initial={initial} /> : <p role="alert">{t("credential_forbidden")}</p>}</div>
  </section>;
}
