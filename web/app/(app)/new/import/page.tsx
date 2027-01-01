/**
 * [INPUT]: 远端 Web 账号、导入服务状态和通知链接中的可选任务 ID。
 * [OUTPUT]: 仓库导入表单、本人进行中的任务和通知指定的单项恢复入口。
 * [POS]: /new/import 仓库迁入页，未登录和演示模式不可用。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { notFound, redirect } from "next/navigation";
import { currentSession } from "@/lib/auth/session";
import { authorize } from "@/lib/imports/access";
import { dashboard } from "@/lib/imports/api";
import { jobById, JobError, report, type Report } from "@/lib/imports/jobs";
import { isId } from "@/lib/imports/storage";
import { ImportPanel } from "@/components/imports/import-panel";

export const dynamic = "force-dynamic";
export async function generateMetadata() { return { title: (await getTranslations("imports"))("title") }; }

function linkedJob(user: string, id: string | string[]): Report | null {
  if (!isId(id)) return null;
  try { return report(jobById(user, id)); }
  catch (error) {
    if (error instanceof JobError && error.status === 404) return null;
    throw error;
  }
}

export default async function ImportRepositoryPage({ searchParams }: { searchParams: Promise<{ job?: string | string[] }> }) {
  if (process.env.OPENGIT_WEB_DATA_SOURCE !== "remote") notFound();
  const session = await currentSession();
  if (!session) redirect("/login");
  const t = await getTranslations("imports");
  const { job } = await searchParams;
  let initial, linked;
  try {
    const access = await authorize(session);
    const active = await dashboard(access, true);
    linked = job === undefined ? undefined : linkedJob(access.user, job);
    initial = active;
  } catch { /* 无效会话和上游异常均不回退样例。 */ }
  const panelKey = linked ? `${linked.id}:${linked.version}` : job === undefined ? "new" : "missing";
  return <section className="grid w-full min-w-0 items-start gap-8 lg:grid-cols-[minmax(15rem,.78fr)_minmax(0,1.22fr)] lg:gap-12">
    <div className="min-w-0 lg:pt-5">
      <div className="section-label text-primary">{t("title")}</div>
      <h1 className="mt-3 font-pixel text-4xl font-semibold leading-tight sm:text-5xl">{t("title")}</h1>
      <p className="mt-4 max-w-md text-sm leading-7 text-muted-foreground">{t("intro")}</p>
      <section className="mt-8 border-y border-border py-5">
        <p className="text-xs leading-6 text-muted-foreground">{t("credential_select_help")}</p>
      </section>
    </div>
    <div className="min-w-0">{initial ? <ImportPanel key={panelKey} initial={initial} linked={linked} /> : <p role="alert">{t("credential_forbidden")}</p>}</div>
  </section>;
}
