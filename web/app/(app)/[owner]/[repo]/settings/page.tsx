/**
 * [INPUT]: 短路径对应的可见仓库、当前有效角色、授权范围及请求的设置标签。
 * [OUTPUT]: 访问权限、维护者常规设置和管理员 Webhooks，演示仅展示只读权限。
 * [POS]: 仓库设置服务端入口，按当前身份筛选面板，直接访问也验证权限。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { repositoryParams } from "../route-params";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { repositoryAccess } from "@/lib/access/data";
import { accessPage } from "@/lib/access/server";
import { getRepoAccess } from "@/lib/directory";
import { readRepository, webDataMode } from "@/lib/opengit/data-source";
import { canMaintainRepository } from "@/lib/repository-settings";
import { LiveRepositoryAccess } from "@/components/access/repository-access";
import { RepositoryAccessLoader } from "@/components/access/repository-access-loader";
import { AccessDirectory } from "@/components/directory/access-directory";
import { RepositoryForm } from "@/components/repository-form";
import { RepositorySettingsTabs } from "@/components/repository-settings-tabs";
import { WebhookSettings } from "@/components/webhooks/settings";
import { LfsUsage } from "@/components/lfs-usage";
import { RepositoryLifecycle } from "@/components/repository-lifecycle";
import { RepositorySecurity } from "@/components/repository-security";
import { openGitClient } from "@/lib/opengit/grpc";

type Props = {
  params: Promise<{ owner: string; repo: string }>;
  searchParams: Promise<{ tab?: string | string[] }>;
};

export async function generateMetadata({ params }: Props) {
  const { owner, repo } = await repositoryParams(params);
  const t = await getTranslations("repository");
  return { title: `${owner}/${repo} · ${t("settings")}` };
}

export default async function SettingsPage({ params, searchParams }: Props) {
  const [{ owner, repo }, { tab }] = await Promise.all([repositoryParams(params), searchParams]);
  if (tab !== undefined && tab !== "general" && tab !== "access" && tab !== "security" && tab !== "webhooks") notFound();
  const repository = await readRepository(owner, repo);
  if (!repository) notFound();
  const path = `${repository.owner}/${repository.name}`;
  if (webDataMode() === "fixtures") {
    const data = getRepoAccess(path);
    if (tab !== "access" || !data) notFound();
    const t = await getTranslations("directory");
    return <RepositorySettingsTabs key={path} access={<div className="grid gap-4">
      <p className="text-xs text-[var(--amber)]">{t("read_only_demo")}</p>
      <AccessDirectory grants={data.grants} rules={data.rules} />
    </div>} />;
  }

  const maintain = canMaintainRepository(repository.role);
  if (!maintain && tab !== "access") notFound();
  // 常规和 Webhooks 不依赖权限目录。只有直接打开访问权限标签时
  // 才在服务端读取并鉴权，其他设置通过客户端延迟读取，避免上游超时阻塞首屏。
  const access = tab === "access" || !maintain
    ? await accessPage(token => repositoryAccess(token, path))
    : null;
  const keys = tab === "security" && maintain ? await accessPage(token => openGitClient().listDeployKeys(token, { repo: path })) : null;
  return <RepositorySettingsTabs key={path}
    general={maintain && <div className="grid gap-5"><RepositoryForm login={owner} repository={repository} /><RepositoryLifecycle repository={repository} /><LfsUsage repository={repository} /></div>}
    access={access ? <LiveRepositoryAccess data={access} /> : <RepositoryAccessLoader repo={path} />}
    security={maintain && <RepositorySecurity owner={owner} name={repo} initialKeys={keys && Array.isArray(keys.keys) ? keys.keys.map(value => { const row = value as Record<string, unknown>; return { id: String(row.id ?? ""), title: String(row.title ?? ""), fingerprint: String(row.fingerprint ?? ""), publicKey: String(row.publicKey ?? row.public_key ?? ""), writable: row.writable === true, expires: String(row.expires ?? "0"), lastUsed: String(row.lastUsed ?? row.last_used ?? "0") }; }) : []} />}
    webhooks={repository.role === "5" ? <WebhookSettings repo={path} /> : null}
  />;
}
