/**
 * [INPUT]: 当前用户可见仓库与真实有效角色。
 * [OUTPUT]: 维护者或管理员的版本绑定基础设置与仓库管理员专属 Webhook 面板。
 * [POS]: 仓库设置页面，直接访问也验证真实权限。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { readRepository, webDataMode } from "@/lib/opengit/data-source";
import { RepositoryForm } from "@/components/repository-form";
import { WebhookSettings } from "@/components/webhooks/settings";
export default async function SettingsPage({ params }: { params: Promise<{ owner: string; repo: string }> }) {
  const t = await getTranslations("repository"); const { owner, repo } = await params;
  if (webDataMode() !== "remote") notFound();
  const repository = await readRepository(owner, repo);
  if (!repository || (repository.role !== "4" && repository.role !== "5")) notFound();
  const path = `${repository.owner}/${repository.name}`;
  return <>
    <h1 className="mb-5 text-xl font-semibold">{t("settings")}</h1>
    <RepositoryForm login={owner} repository={repository} />
    {repository.role === "5" && <WebhookSettings key={path} repo={path} />}
  </>;
}
