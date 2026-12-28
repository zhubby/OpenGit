/**
 * [INPUT]: 真实仓库短路径、当前用户权限和浏览器表单输入。
 * [OUTPUT]: 可创建普通 Issue 的双语页面，受限元数据仅向有权限账号展示。
 * [POS]: Issue 新建路由，演示数据源保持只读。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { repositoryHref } from "@/lib/resource-routes";
import { repositoryParams } from "../../route-params";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { openGitClient } from "@/lib/opengit/grpc";
import { currentSession } from "@/lib/auth/session";
import { IssueForm } from "@/components/issues/issue-form";
import { readRepository, webDataMode } from "@/lib/opengit/data-source";

export async function generateMetadata() { return { title: (await getTranslations("issues"))("new_issue") }; }
export default async function NewIssuePage({ params }: { params: Promise<{ owner: string; repo: string }> }) {
  const { owner, repo } = await repositoryParams(params);
  if (webDataMode() !== "remote") notFound();
  const repository = await readRepository(owner, repo);
  if (!repository) notFound();
  const t = await getTranslations("issues");
  // 领域授权仍由上游检查，页面只避免展示已知无权的受限字段。
  const session = await currentSession();
  if (!session) notFound();
  const access = await openGitClient().getRepository(session.token, { repo: `${owner}/${repo}` });
  const metadata = await openGitClient().listMetadata(session.token, { repo: `${owner}/${repo}` });
  const knownLabels = Array.isArray(metadata.labels) ? metadata.labels.map(item => String(item.name)) : [];
  const knownMilestones = Array.isArray(metadata.milestones) ? metadata.milestones.map(item => String(item.name)) : [];
  return <><Link href={`${repositoryHref(owner, repo)}/issues`} className="terminal-link">{t("all_issues")}</Link><h1 className="my-5 text-2xl font-semibold">{t("new_issue")}</h1><section className="panel">{access.archived ? <p className="p-5">{t("archived_read_only")}</p> : <IssueForm owner={owner} repo={repo} knownLabels={knownLabels} knownMilestones={knownMilestones} canTriage={BigInt(String(access.role ?? "0")) >= BigInt(2)} />}</section></>;
}
