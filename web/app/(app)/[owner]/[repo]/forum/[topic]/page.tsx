/**
 * [INPUT]: 正式仓库短路径、讨论 ID 与当前账号。
 * [OUTPUT]: 双语详情标题、主题、首批回复与有效角色。
 * [POS]: 讨论区主题路由。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { ForumTopicPage } from "@/components/knowledge/forum-topic-page";
import { positiveInt } from "@/lib/api/opengit";
import { forumLimit, type Reply, type Topic } from "@/lib/knowledge";
import { openGitClient } from "@/lib/opengit/grpc";
import { knowledgeContext, knowledgeProblem, sampleReply, sampleTopic } from "@/lib/opengit/knowledge";
import { repositoryParams } from "../../route-params";

type Props = { params: Promise<{ owner: string; repo: string; topic: string }> };

export async function generateMetadata({ params }: Props) {
  const { owner, repo, topic } = await repositoryParams(params);
  const t = await getTranslations("repository");
  return { title: `#${topic} · ${owner}/${repo} · ${t("forum")}` };
}

export default async function RepoForumTopicPage({ params }: Props) {
  const { owner, repo: name, topic } = await repositoryParams(params);
  if (topic.startsWith("0") || !positiveInt(topic)) notFound();
  try {
    const { repo, session, access } = await knowledgeContext(owner, name);
    if (!session) {
      if (repo !== "alice/demo" || topic !== sampleTopic.id) notFound();
      return <ForumTopicPage repo={repo} access={access} initialTopic={sampleTopic} initialReplies={[sampleReply]} />;
    }
    const client = openGitClient();
    const [data, replies] = await Promise.all([
      client.getForumTopic(session.token, { repo, id: topic }),
      client.listForumReplies(session.token, { repo, topic, limit: String(forumLimit + 1) }),
    ]);
    return <ForumTopicPage key={repo + "/" + topic} repo={repo} access={access}
      initialTopic={data as Topic} initialReplies={replies.replies as Reply[]} />;
  } catch (error) { return knowledgeProblem(error); }
}
