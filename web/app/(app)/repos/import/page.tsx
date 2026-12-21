/**
 * [INPUT]: 远端 Web 账号、导入服务状态和用户本人任务。
 * [OUTPUT]: 仓库导入表单与可恢复的任务列表。
 * [POS]: 远端建仓入口的仓库迁入子页，未登录和演示模式不可用。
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
  return <section className="mx-auto grid min-w-0 max-w-3xl gap-5">
    <h1 className="font-pixel text-2xl">{t("title")}</h1>
    {initial ? <ImportPanel initial={initial} /> : <p role="alert">{t("credential_forbidden")}</p>}
  </section>;
}
