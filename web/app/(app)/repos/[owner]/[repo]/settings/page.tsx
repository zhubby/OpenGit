/**
 * [INPUT]: 当前用户可见仓库与真实有效角色。
 * [OUTPUT]: 常规设置与仓库管理员专属 Webhooks 标签及其内容。
 * [POS]: 仓库设置页面，直接访问也验证真实权限。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { notFound } from "next/navigation";
import { readRepository, webDataMode } from "@/lib/opengit/data-source";
import { RepositoryForm } from "@/components/repository-form";
import { RepositorySettingsTabs } from "@/components/repository-settings-tabs";
import { WebhookSettings } from "@/components/webhooks/settings";

export default async function SettingsPage({ params }: { params: Promise<{ owner: string; repo: string }> }) {
  const { owner, repo } = await params;
  if (webDataMode() !== "remote") notFound();
  const repository = await readRepository(owner, repo);
  if (!repository || (repository.role !== "4" && repository.role !== "5")) notFound();
  const path = `${repository.owner}/${repository.name}`;
  return <RepositorySettingsTabs key={path}
    general={<RepositoryForm login={owner} repository={repository} />}
    webhooks={repository.role === "5" ? <WebhookSettings repo={path} /> : null}
  />;
}
