/**
 * [INPUT]: 正式仓库短路径、当前账号、讨论分类与主题。
 * [OUTPUT]: 双语讨论区标题、筛选选项、首批主题和发帖权限。
 * [POS]: 讨论区列表路由。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { ForumPage } from "@/components/knowledge/forum-page";
import { forumLimit, type Topic } from "@/lib/knowledge";
import { openGitClient } from "@/lib/opengit/grpc";
import { knowledgeContext, knowledgeProblem, sampleReply, sampleTopic } from "@/lib/opengit/knowledge";
import { repositoryParams } from "../route-params";

type Props = { params: Promise<{ owner: string; repo: string }> };

export async function generateMetadata({ params }: Props) {
  const { owner, repo } = await repositoryParams(params);
  const t = await getTranslations("repository");
  return { title: `${owner}/${repo} · ${t("forum")}` };
}

export default async function RepoForumPage({ params }: Props) {
  const { owner, repo: name } = await repositoryParams(params);
  try {
    const { repo, session, access } = await knowledgeContext(owner, name);
    if (!session) return <ForumPage repo={repo} access={access} categories={["general"]}
      initial={repo === "alice/demo" ? [sampleTopic] : []} sampleReplies={{ [sampleTopic.id]: [sampleReply.body] }} />;
    const client = openGitClient();
    const [topics, categories] = await Promise.all([
      client.listForumTopics(session.token, { repo, limit: String(forumLimit + 1) }),
      client.listForumCategories(session.token, { repo }),
    ]);
    return <ForumPage key={repo} repo={repo} access={access} initial={topics.topics as Topic[]}
      categories={(categories.categories as { name: string }[]).map(item => item.name)} />;
  } catch (error) { return knowledgeProblem(error); }
}
